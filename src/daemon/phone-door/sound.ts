import { directory, type Directory, type Login, type ProfileId } from './wire/directory.ts'

type Body = Omit<Directory, 'rev'>
type Profile = Body['profiles'][number]

const MAY_BE_ABSENT = {
  login: ['account', 'account_id', 'billing', 'local', 'limited_until', 'meters', 'stale', 'as_of'],
  chat: ['account_id', 'binding', 'main_spent_usd'],
  crewmate: ['login', 'account_id', 'binding', 'context', 'spent_usd', 'tokens'],
} as const satisfies Record<string, readonly string[]>
const FAULTY = /\.profiles\[(\d+)\]\.(?:logins\[(\d+)\]|folders\[(\d+)\]\.chats\[(\d+)\](?:\.crew\[(\d+)\])?)\.([a-z_]+)/
const MOST_CUTS = 64

const without = <T extends object>(held: T, key: string): T => Object.fromEntries(Object.entries(held).filter(([name]) => name !== key)) as T
const changedAt = <T>(list: readonly T[], at: number, change: (item: T) => T | null): T[] => list.flatMap((item, index) => (index !== at ? [item] : (change(item) ?? []) as T | T[]))

function withoutTheFaulty(body: Body, faultAt: string): Body | null {
  const read = FAULTY.exec(faultAt)
  if (read === null) return null
  const [, profile, login, folder, chat, crewmate, key = ''] = read
  const absent = (kind: keyof typeof MAY_BE_ABSENT): boolean => (MAY_BE_ABSENT[kind] as readonly string[]).includes(key)
  if (login === undefined && !absent(crewmate === undefined ? 'chat' : 'crewmate')) return null
  const inProfile = (held: Profile): Profile => {
    if (login !== undefined) return { ...held, logins: changedAt(held.logins, Number(login), each => (absent('login') ? without(each, key) : key === 'windows' && Array.isArray(each.windows) && each.windows.length > 0 ? { ...each, windows: [] } : null)) }
    return {
      ...held,
      folders: changedAt(held.folders, Number(folder), within => ({
        ...within,
        chats: changedAt(within.chats, Number(chat), each => (crewmate === undefined ? without(each, key) : { ...each, crew: changedAt(each.crew, Number(crewmate), mate => without(mate, key)) })),
      })),
    }
  }
  return { profiles: changedAt(body.profiles, Number(profile), inProfile) }
}

const namedTwice = (login: Login): boolean => login.meters !== undefined && new Set(login.meters.map(meter => meter.key)).size !== login.meters.length

function sound(built: Body, at: string): { readonly body: Body; readonly read: Body | null } {
  let body = built
  for (let cuts = 0; cuts < MOST_CUTS; cuts++) {
    const read = directory({ rev: 0, ...body }, at)
    if (read.ok) {
      const once = (held: Body): Body => ({ profiles: held.profiles.map(profile => ({ ...profile, logins: profile.logins.map(login => (namedTwice(login) ? without(login, 'meters') : login)) })) })
      return { body: once(body), read: once({ profiles: read.value.profiles }) }
    }
    const less = withoutTheFaulty(body, read.fault.at)
    if (less === null) break
    body = less
  }
  return { body, read: null }
}

export function soundDirectory(built: Body): Body {
  return sound(built, 'directory').body
}

export function soundLogins(kept: readonly unknown[], at: string): readonly Login[] {
  return sound({ profiles: [{ id: 'kept' as ProfileId, name: 'kept', logins: kept as readonly Login[], folders: [] }] }, at).read?.profiles[0]?.logins ?? []
}
