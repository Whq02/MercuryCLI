import './noStartFolderLookup.js'
import { ENGINE_FLAG } from '../../models/local-engine/server/identity.js'
import { runLocalEngine } from '../../models/local-engine/server/main.js'

const args = process.argv.slice(2)
const code = await runLocalEngine(args[0] === ENGINE_FLAG ? args.slice(1) : args)
if (code !== 0) process.exitCode = code
