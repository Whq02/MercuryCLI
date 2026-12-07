export function isGoogleRedirect(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308
}

export function googleRedirectWords(status: number, setting: string): string {
  return `The Google address answered with a redirect (HTTP ${status}), so nothing more was sent. Set ${setting} to the final address.`
}
