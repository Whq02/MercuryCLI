export async function atATime<T, R>(most: number, items: readonly T[], work: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const done: R[] = []
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(most, items.length) }, async () => {
      while (next < items.length) {
        const index = next++
        done[index] = await work(items[index]!, index)
      }
    }),
  )
  return done
}
