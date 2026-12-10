import json
import sys
from mercury_cli_sdk import MercuryError
from mercury_cli_sdk.executable import executable_of

answers = []
for call in json.load(sys.stdin):
    try: answers.append({'argv': executable_of(call['executable'], call['env'], call['cwd'], 'win32')})
    except MercuryError as error: answers.append({'refusal': str(error)})
json.dump(answers, sys.stdout)
