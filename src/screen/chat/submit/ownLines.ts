let sent = 0

export function noteOwnLine(): void {
  sent += 1
}

export function ownLinesSent(): number {
  return sent
}
