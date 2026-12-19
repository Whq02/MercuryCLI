async function record() {
  let sent = 0
  let ended = false
  const handle = await addon.startCapture(bytes => {
    if (!ended) {
      sent += bytes.length
      process.stdout.write(bytes)
    }
  })
  const signal = await new Promise(resolve => {
    process.stdin.once('data', data => resolve(data[0]))
    process.stdin.once('end', () => resolve(null))
    process.stderr.write('ready\n')
  })
  if (signal !== 113) {
    addon.cancelCapture(handle)
    return
  }
  const pcm = await addon.stopCapture(handle)
  ended = true
  if (sent < pcm.length) process.stdout.write(pcm.subarray(sent))
  const errors = addon.lastCaptureErrors(handle)
  if (errors) process.stderr.write(JSON.stringify(errors))
}
record().then(
  () => process.stdout.write('', () => process.exit(0)),
  error => process.stderr.write(String(error?.message || error), () => process.exit(2)),
)
