import { createServer, type Server } from 'node:http'

export type Asked = { method: string; headers: Headers }
export type Answer = Response | { cutAfter: string }

export const sse = (event: unknown): string => `data: ${JSON.stringify(event)}\n\n`
export const json = (answer: unknown, status = 200): Response => Response.json(answer, { status })
export const events = (...sent: string[]): Response => new Response(sent.join(''), { headers: { 'content-type': 'text/event-stream' } })
export const bodyOf = (raw: string): Record<string, unknown> => {
  try {
    return JSON.parse(raw) as Record<string, unknown>
  } catch {
    return {}
  }
}

const providers: Server[] = []

async function listening(answer: (method: string, url: string, headers: Headers, raw: Buffer) => Answer | Promise<Answer>): Promise<string> {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', piece => chunks.push(piece as Buffer))
    req.on('end', async () => {
      const said = await answer(req.method ?? '', req.url ?? '', new Headers(req.headers as Record<string, string>), Buffer.concat(chunks))
      if (said instanceof Response) {
        res.writeHead(said.status, Object.fromEntries(said.headers))
        res.end(await said.text())
        return
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write(said.cutAfter, () => res.destroy())
    })
  })
  providers.push(server)
  await new Promise<void>(open => server.listen(0, '127.0.0.1', open))
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`
}

export function standInProvider(answer: (request: Asked, raw: string, path: string) => Answer): Promise<string> {
  return listening((method, url, headers, raw) => answer({ method, headers }, raw.toString('utf8'), url.split('?')[0] ?? ''))
}

export function standInFetch(fetch: (request: Request) => Response | Promise<Response>): Promise<string> {
  return listening((method, url, headers, raw) => fetch(new Request(`http://${headers.get('host')}${url}`, { method, headers, ...(method === 'GET' || method === 'HEAD' ? {} : { body: raw.toString('utf8') }) })))
}

export function closeStandInProviders(): void {
  for (const server of providers) {
    server.closeAllConnections()
    server.close()
  }
}
