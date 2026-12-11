from mercury_cli_sdk import AgentDefinition, RunOptions, connect, define_agent, run, run_sync


async def typed() -> None:
    reviewer = define_agent({'description': 'Reviews a change', 'prompt': 'Review the change.', 'tools': ['Read'], 'maxTurns': 3, 'outputSchema': {'type': 'object', 'properties': {'verdict': {'type': 'string'}}, 'required': ['verdict']}, 'schemaMode': 'strict'})
    reader: AgentDefinition = {'description': 'Reads', 'prompt': 'Read and report.', 'effort': 'high', 'permissionMode': 'default', 'instructionProfile': 'auto', 'memory': 'project', 'isolation': 'worktree', 'outputSchema': '{"type":"object"}'}
    task = await run('Review it', agent='reviewer', agent_defs={'reviewer': reviewer, 'reader': reader})
    await task.close()
    session = await connect(agent_defs={'reviewer': reviewer})
    await session.close()
    run_sync('Review it', agent_defs={'planner': {'description': 'Plans', 'prompt': 'Plan the work.', 'effort': 2, 'background': True}})
    RunOptions(agent_defs={'reviewer': reviewer})
