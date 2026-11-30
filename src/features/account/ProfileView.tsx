import { CalendarPlus, Dumbbell, LogOut, Ruler, Settings2, Target, UserRound } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router'
import ErrorFallback from '@/components/feedback/ErrorFallback'
import { BodyMetricsFields, GoalField, TrainingPreferencesFields } from '@/components/fitness/FitnessProfileFields'
import { Alert, Button, Card, EmptyState, Skeleton, ThemeToggle } from '@/components/ui'
import { EXPERIENCE_LEVEL_OPTIONS, GOAL_OPTIONS, PROFILE_FIELD_LABELS } from '@/constants/fitness-profile'
import { APP_LOCALE } from '@/constants/locale'
import { ROUTES } from '@/constants/routes'
import { ProfileHeader } from '@/features/account/ProfileHeader'
import ProfileSectionCard, { SummaryList } from '@/features/account/ProfileSectionCard'
import { FitnessSectionForm, PersonalInfoForm } from '@/features/account/ProfileSectionForms'
import SecurityCard from '@/features/account/SecurityCard'
import { useWeightHistory } from '@/features/account/useWeightHistory'
import WeightHistoryCard from '@/features/account/WeightHistoryCard'
import { useAsyncTask } from '@/hooks/useAsyncTask'
import { useAuth } from '@/hooks/useAuth'
import { getErrorFeedback } from '@/services/api/error-feedback'
import { getFitnessProfile } from '@/services/api/fitness-profile'
import type { AuthUser } from '@/types/auth'
import type { FitnessProfile, FitnessProfileField } from '@/types/fitness-profile'
import { describeAge, describeProfile } from '@/utils/fitness-profile'
import { isSignOutCancelled } from '@/utils/sign-out-guard'

type SectionId = 'personal' | 'body' | 'goals' | 'training'

const memberSince = (iso: string) => {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? '' : new Intl.DateTimeFormat(APP_LOCALE, { month: 'long', year: 'numeric' }).format(date)
}

/**
 * The Profile page (FIT-13): header with hero, avatar, name, goal and statistics, then five
 * section cards. All values are the signed-in user's stored data; one card is edited at a time.
 */
function ProfileView() {
  const { user } = useAuth()
  const load = useAsyncTask((signal) => getFitnessProfile({ signal }))
  const { run } = load
  // The latest saved profile (after an edit); otherwise the loaded one.
  const [saved, setSaved] = useState<FitnessProfile | null>(null)
  const [editing, setEditing] = useState<SectionId | null>(null)
  // Field to focus when a card's form opens from a shortcut rather than its Edit button.
  const [focusField, setFocusField] = useState<FitnessProfileField | undefined>()
  const [status, setStatus] = useState<{ section: SectionId; text: string } | null>(null)
  // FIT-16: each history change returns the profile (the latest entry is the current weight).
  const weightHistory = useWeightHistory(setSaved)

  useEffect(() => {
    void run()
  }, [run])

  if (!user) return null

  const loading = load.state.status === 'idle' || load.state.status === 'loading'
  const profile = saved ?? (load.state.status === 'success' ? load.state.data : null)

  const toggle = (section: SectionId, field?: FitnessProfileField) => {
    setStatus(null)
    setFocusField(field)
    setEditing((current) => (current === section ? null : section))
  }
  const finish = (section: SectionId, changed: boolean) => {
    setEditing(null)
    setStatus(changed ? { section, text: 'Saved.' } : null)
  }
  const statusFor = (section: SectionId) => (status?.section === section ? status.text : null)
  const cardProps = (section: SectionId) => ({
    editing: editing === section,
    onToggleEdit: () => toggle(section),
    editLocked: editing !== null,
    status: statusFor(section),
  })
  const fitnessCard = (section: Exclude<SectionId, 'personal'>, fields: Parameters<typeof FitnessSectionForm>[0]['fields']) =>
    profile && (
      <FitnessSectionForm
        profile={profile}
        fields={fields}
        focusField={focusField}
        onCancel={() => finish(section, false)}
        onSaved={(updated) => {
          if (updated) setSaved(updated)
          // A saved weight is recorded in the history (FIT-16): show the new entry.
          if (updated && updated.weightKg !== profile.weightKg) void weightHistory.reload()
          finish(section, updated !== null)
        }}
      />
    )

  const personal = (
    <ProfileSectionCard
      title="Personal Information"
      icon={<UserRound />}
      {...cardProps('personal')}
      form={<PersonalInfoForm onDone={(changed) => finish('personal', changed)} />}
    >
      <SummaryList
        rows={[
          { label: 'Name', value: user.name },
          { label: 'Email', value: user.email },
          { label: 'Member since', value: memberSince(user.createdAt) },
        ]}
      />
    </ProfileSectionCard>
  )

  const account = <AccountSettingsCard user={user} />

  let fitnessCards: { body: ReactNode; goals: ReactNode; training: ReactNode } | null = null
  let fitnessStatus: ReactNode = null

  if (loading) {
    fitnessStatus = <FitnessCardsSkeleton />
  } else if (load.state.status === 'error' && !saved) {
    fitnessStatus = (
      <Card padding="none">
        <ErrorFallback
          variant="section"
          title="Couldn’t load your fitness profile"
          description={getErrorFeedback(load.state.error)?.message}
          onRetry={() => void load.retry()}
          headingLevel="h2"
        />
      </Card>
    )
  } else if (!profile) {
    fitnessStatus = <MissingProfile />
  } else {
    const text = describeProfile(profile)
    const goal = GOAL_OPTIONS.find((option) => option.value === profile.goal)
    const experience = EXPERIENCE_LEVEL_OPTIONS.find((option) => option.value === profile.experienceLevel)
    fitnessCards = {
      body: (
        <ProfileSectionCard title="Body Information" icon={<Ruler />} {...cardProps('body')} form={fitnessCard('body', BodyMetricsFields)}>
          <div className="flex flex-col gap-4">
            <SummaryList
              rows={[
                { label: PROFILE_FIELD_LABELS.sex, value: text.sex },
                { label: PROFILE_FIELD_LABELS.birthYear, value: text.birthYear },
                { label: 'Age', value: describeAge(profile) },
                { label: PROFILE_FIELD_LABELS.heightCm, value: text.heightCm },
                { label: PROFILE_FIELD_LABELS.weightKg, value: text.weightKg },
              ]}
            />
            {profile.birthYear === null && (
              <Alert
                title="Add your birth year"
                action={
                  <Button
                    variant="secondary"
                    leftIcon={<CalendarPlus aria-hidden="true" />}
                    disabled={editing !== null}
                    onClick={() => toggle('body', 'birthYear')}
                  >
                    Add birth year
                  </Button>
                }
              >
                Your age is saved as you entered it ({profile.age}) and doesn’t update. With your birth year, it stays up to date.
              </Alert>
            )}
          </div>
        </ProfileSectionCard>
      ),
      goals: (
        <ProfileSectionCard title="Fitness Goals" icon={<Target />} {...cardProps('goals')} form={fitnessCard('goals', GoalField)}>
          <SummaryList rows={[{ label: PROFILE_FIELD_LABELS.goal, value: text.goal }]} />
          {goal && <p className="mt-2 text-body-sm text-foreground-muted">{goal.description}</p>}
        </ProfileSectionCard>
      ),
      training: (
        <ProfileSectionCard
          title="Training Preferences"
          icon={<Dumbbell />}
          {...cardProps('training')}
          form={fitnessCard('training', TrainingPreferencesFields)}
        >
          <SummaryList
            rows={[
              { label: PROFILE_FIELD_LABELS.trainingDaysPerWeek, value: `${text.trainingDaysPerWeek} per week` },
              { label: PROFILE_FIELD_LABELS.experienceLevel, value: text.experienceLevel },
            ]}
          />
          {experience && <p className="mt-2 text-body-sm text-foreground-muted">{experience.description}</p>}
        </ProfileSectionCard>
      ),
    }
  }

  return (
    <section className="flex flex-col gap-4 md:gap-6" aria-labelledby="page-title">
      <h1 id="page-title" className="sr-only">
        Profile
      </h1>
      <ProfileHeader user={user} profile={profile} loading={loading} />
      {fitnessStatus}
      <div className="grid items-start gap-4 md:gap-6 lg:grid-cols-2">
        <div className="flex flex-col gap-4 md:gap-6">
          {personal}
          {fitnessCards?.body}
          {fitnessCards && <WeightHistoryCard history={weightHistory} />}
        </div>
        <div className="flex flex-col gap-4 md:gap-6">
          {fitnessCards?.goals}
          {fitnessCards?.training}
          {account}
          <SecurityCard email={user.email} />
        </div>
      </div>
    </section>
  )
}

/** Email, appearance and logging out (password and sessions: the Security card, FIT-16). */
function AccountSettingsCard({ user }: { user: AuthUser }) {
  const { logout } = useAuth()
  const navigate = useNavigate()
  const [loggingOut, setLoggingOut] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const onLogout = async () => {
    setError(null)
    setLoggingOut(true)
    try {
      await logout()
      navigate(ROUTES.login, { replace: true })
    } catch (caught) {
      setLoggingOut(false)
      if (isSignOutCancelled(caught)) return
      setError('Couldn’t log out. Check your connection and try again.')
    }
  }

  return (
    <ProfileSectionCard title="Account Settings" icon={<Settings2 />}>
      <div className="flex flex-col gap-4">
        <SummaryList rows={[{ label: 'Email', value: user.email }]} />
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          {/* ThemeToggle's own legend ("Theme") is the accessible name. */}
          <span className="text-body-sm text-foreground-muted" aria-hidden="true">
            Theme
          </span>
          {/* Below sm the toggle has its own row: it fills it and its options share the width, so it
              fits a 320 px screen (its natural width is wider than the card there). */}
          <ThemeToggle className="max-sm:w-full max-sm:[&>div]:w-full max-sm:[&_label]:min-w-0 max-sm:[&_label]:flex-1 max-sm:[&_label]:gap-1.5 max-sm:[&_label]:px-2" />
        </div>
        {error && (
          <Alert variant="danger" live>
            {error}
          </Alert>
        )}
        <Button variant="outline" leftIcon={<LogOut aria-hidden="true" />} loading={loggingOut} loadingText="Logging out…" onClick={() => void onLogout()}>
          Log out
        </Button>
      </div>
    </ProfileSectionCard>
  )
}

function FitnessCardsSkeleton() {
  return (
    <div aria-busy="true" className="flex flex-col gap-3">
      <p role="status" className="sr-only">
        Loading your fitness profile…
      </p>
      <div className="grid gap-4 md:gap-6 lg:grid-cols-3">
        {[0, 1, 2].map((key) => (
          <Skeleton key={key} shape="rect" className="h-40 w-full" />
        ))}
      </div>
    </div>
  )
}

/** The onboarding gate normally prevents this; re-checking the session sends the user to onboarding. */
function MissingProfile() {
  const { refresh } = useAuth()
  return (
    <Card padding="none">
      <EmptyState
        icon={<Target />}
        title="Your fitness profile isn’t set up"
        description="Add your body details and goals so Fitness AI can personalise your training."
        headingLevel="h2"
        action={<Button onClick={() => void refresh()}>Set up fitness profile</Button>}
      />
    </Card>
  )
}

export default ProfileView
