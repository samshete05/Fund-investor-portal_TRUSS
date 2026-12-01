export const genericSignInError = 'Unable to sign in with those details. Check them and try again.'

export async function withGenericSignInError(operation: () => Promise<unknown>): Promise<string | null> {
  try {
    await operation()
    return null
  } catch {
    return genericSignInError
  }
}
