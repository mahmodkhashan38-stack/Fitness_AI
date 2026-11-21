import { describe, expect, it } from 'vitest'
import { validatePasswordChange } from '@/utils/password'

const EMAIL = 'alex@example.com'

describe('validatePasswordChange (FIT-16, same rules as registration)', () => {
  it.each([
    [{ currentPassword: '', newPassword: '' }, { currentPassword: 'Enter your current password.', newPassword: 'Create a password.' }],
    [{ currentPassword: 'old password!', newPassword: 'short' }, { newPassword: 'Use at least 12 characters.' }],
    [{ currentPassword: 'old password!', newPassword: 'x'.repeat(129) }, { newPassword: 'Use at most 128 characters.' }],
    [{ currentPassword: 'old password!', newPassword: 'Alex@Example.com' }, { newPassword: 'Your password can’t be your email address.' }],
    [{ currentPassword: 'the same passphrase', newPassword: 'the same passphrase' }, { newPassword: 'Choose a password different from your current one.' }],
    [{ currentPassword: 'old password!', newPassword: 'a brand new passphrase' }, {}],
  ])('%j', (values, errors) => {
    expect(validatePasswordChange(values, EMAIL)).toEqual(errors)
  })

  it('counts characters after NFKC normalisation, like the API', () => {
    // "ｆｕｌｌｗｉｄｔｈ" letters normalise to ASCII; 12 of them are 12 characters either way.
    expect(validatePasswordChange({ currentPassword: 'x', newPassword: 'ａｂｃｄｅｆｇｈｉｊｋｌ' }, EMAIL)).toEqual({})
  })
})
