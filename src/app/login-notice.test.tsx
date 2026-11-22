import { act, render, screen } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { describe, expect, it } from 'vitest'
import LoginPage from '@/pages/LoginPage'
import { createAuthValue, TestAuthProvider } from '@/test/auth'

async function renderLogin(accountDeleted: boolean) {
  const router = createMemoryRouter([{ path: '/login', element: <LoginPage /> }], { initialEntries: ['/login'] })
  render(
    <TestAuthProvider value={createAuthValue({ status: 'unauthenticated', accountDeleted })}>
      <RouterProvider router={router} />
    </TestAuthProvider>,
  )
  await act(async () => {})
}

describe('login page after deleting the account', () => {
  it('confirms the deletion', async () => {
    await renderLogin(true)
    expect(screen.getByText('Your account and all its data were deleted.').closest('[role=status]')).toBeTruthy()
  })

  it('shows nothing extra otherwise', async () => {
    await renderLogin(false)
    expect(screen.queryByText(/were deleted/)).toBeNull()
  })
})
