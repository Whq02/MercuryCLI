from mercury_cli_sdk import define_agent, run_sync

run_sync('x', agent_defs={'reader': {'descripton': 'Reads', 'prompt': 'Read and report.'}})
run_sync('x', agent_defs={'reader': {'description': 'Reads', 'prompt': 'Read and report.', 'maxTurns': 'three'}})
define_agent({'description': 'Reads', 'prompt': 'Read and report.', 'schemaMode': 'loose'})
define_agent({'description': 'Reads', 'prompt': 'Read and report.', 'memory': 'global'})
