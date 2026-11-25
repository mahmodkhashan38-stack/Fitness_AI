import { Camera, Dumbbell, Gauge, ImageUp, Target } from 'lucide-react'
import { useState } from 'react'
import { Avatar, Badge, Button, IconButton, Skeleton } from '@/components/ui'
import ProfileImageDialog from '@/features/account/ProfileImageDialog'
import type { ProfileImageKind } from '@/types/profile-images'
import type { AuthUser } from '@/types/auth'
import type { FitnessProfile } from '@/types/fitness-profile'
import { cn } from '@/utils/cn'
import { describeProfile } from '@/utils/fitness-profile'

/**
 * Full-width banner: the user's own cover image once uploaded, otherwise (or if it fails to load)
 * a default cover made only from theme tokens. Decorative either way: the edit control sits outside.
 * Always 3:1, the shape of the cover crop (PROFILE_IMAGE_SPECS.cover), so every screen shows exactly
 * the area the user chose.
 */
export function ProfileHero({ imageSrc }: { imageSrc?: string | null }) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null)
  const showImage = Boolean(imageSrc) && failedSrc !== imageSrc
  return (
    <div className="relative aspect-[3/1] w-full overflow-hidden" aria-hidden="true" data-testid="profile-hero">
      {showImage ? (
        <img src={imageSrc ?? undefined} alt="" className="size-full object-cover" decoding="async" onError={() => setFailedSrc(imageSrc ?? null)} />
      ) : (
        <div
          className={cn(
            'relative size-full',
            'bg-[radial-gradient(circle_at_78%_30%,color-mix(in_oklab,var(--color-primary)_28%,transparent),transparent_55%),linear-gradient(135deg,var(--color-surface-elevated),var(--color-surface-muted)_55%,var(--color-background))]',
          )}
        >
          <Dumbbell className="absolute top-1/2 right-[8%] size-28 -translate-y-1/2 -rotate-12 text-foreground opacity-[0.07] sm:size-36 lg:size-44" strokeWidth={1.25} />
        </div>
      )}
    </div>
  )
}

const STAT_ORDER = [
  { field: 'weightKg', label: 'Weight' },
  { field: 'heightCm', label: 'Height' },
  { field: 'trainingDaysPerWeek', label: 'Training' },
] as const

/** The three real statistics from the stored profile: weight, height, weekly training days. Nothing invented. */
export function ProfileStats({ profile }: { profile: FitnessProfile }) {
  const text = describeProfile(profile)
  const values: Record<(typeof STAT_ORDER)[number]['field'], string> = {
    weightKg: text.weightKg,
    heightCm: text.heightCm,
    trainingDaysPerWeek: `${text.trainingDaysPerWeek} / week`,
  }
  return (
    <dl className="grid grid-cols-3 gap-2 sm:gap-3 lg:min-w-[26rem]" aria-label="Your statistics">
      {STAT_ORDER.map(({ field, label }) => (
        <div key={field} className="flex min-w-0 flex-col-reverse items-center justify-end gap-0.5 rounded-control bg-surface-muted px-1.5 py-3 text-center">
          <dt className="text-caption text-foreground-muted">{label}</dt>
          {/* Wraps on very narrow phones (320 px) instead of overflowing the tile. */}
          <dd className="numeric text-body-sm leading-tight font-semibold text-balance text-foreground min-[380px]:text-body sm:text-body-lg">
            {values[field]}
          </dd>
        </div>
      ))}
    </dl>
  )
}

function StatsSkeleton() {
  return (
    <div className="grid grid-cols-3 gap-2 sm:gap-3 lg:min-w-[26rem]">
      {STAT_ORDER.map(({ field }) => (
        <Skeleton key={field} shape="rect" className="h-[4.25rem] rounded-control" />
      ))}
    </div>
  )
}

/**
 * Banner, silhouette avatar overlapping it, the user's name, goal and (once chosen, FIT-15)
 * experience level, and the statistics. An unset experience level is simply not shown.
 */
export function ProfileHeader({
  user,
  profile,
  loading,
}: {
  user: AuthUser
  /** Null while loading, after an error, or if no profile exists: no statistics or goal are shown then. */
  profile: FitnessProfile | null
  loading: boolean
}) {
  const [editing, setEditing] = useState<ProfileImageKind | null>(null)
  const [notice, setNotice] = useState('')
  return (
    <div className="overflow-hidden rounded-card border border-border bg-surface shadow-card">
      <div className="relative">
        <ProfileHero imageSrc={user.coverUrl} />
        <Button
          variant="secondary"
          size="sm"
          leftIcon={<ImageUp aria-hidden="true" />}
          onClick={() => setEditing('cover')}
          className="absolute top-3 right-3 bg-surface/90 shadow-card backdrop-blur-sm"
        >
          {user.coverUrl ? 'Change cover' : 'Add cover'}
        </Button>
      </div>
      <div className="flex flex-col gap-5 px-4 pb-5 sm:px-6 sm:pb-6 lg:flex-row lg:items-end lg:justify-between lg:gap-8 lg:px-8 lg:pt-5">
        <div className="flex min-w-0 flex-col gap-3 sm:flex-row sm:items-end sm:gap-5">
          <div className="relative -mt-10 w-fit shrink-0 sm:-mt-14 lg:-mt-[4.75rem]">
            <Avatar
              name={user.avatarUrl ? `Profile photo of ${user.name}` : `Profile picture of ${user.name}`}
              src={user.avatarUrl ?? undefined}
              fallback="silhouette"
              size="xl"
              className="size-20 ring-4 ring-surface sm:size-28"
            />
            <IconButton
              label={user.avatarUrl ? 'Change profile photo' : 'Add profile photo'}
              icon={<Camera />}
              variant="secondary"
              size="sm"
              onClick={() => setEditing('avatar')}
              className="absolute -right-1 -bottom-1 rounded-full shadow-card ring-2 ring-surface"
            />
          </div>
          <div className="flex min-w-0 flex-col gap-1.5 sm:pb-1">
            <p className="text-h2 break-words text-foreground">{user.name}</p>
            {loading ? (
              <Skeleton className="h-6 w-32" />
            ) : (
              profile && (
                <p className="flex flex-wrap items-center gap-2 text-body-sm text-foreground-muted">
                  <span className="sr-only">Main goal:</span>
                  <Badge variant="primary" icon={<Target aria-hidden="true" />}>
                    {describeProfile(profile).goal}
                  </Badge>
                  {profile.experienceLevel && (
                    <>
                      <span className="sr-only">Experience level:</span>
                      <Badge icon={<Gauge aria-hidden="true" />}>{describeProfile(profile).experienceLevel}</Badge>
                    </>
                  )}
                </p>
              )
            )}
          </div>
        </div>
        {loading ? <StatsSkeleton /> : profile && <ProfileStats profile={profile} />}
      </div>
      <p role="status" className={cn('px-4 pb-4 text-body-sm text-success sm:px-6 lg:px-8', !notice && 'sr-only')}>
        {notice}
      </p>
      {(['avatar', 'cover'] as const).map((kind) => (
        <ProfileImageDialog key={kind} kind={kind} open={editing === kind} onClose={() => setEditing(null)} onChanged={setNotice} />
      ))}
    </div>
  )
}
