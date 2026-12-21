"""Edit calls for a harness whose edit tool does not take an old and a new string."""


def omp(name, schema, step, body, project):
    return name, {"input": "@@:open %s\n@@:find\n%s\n@@:rep\n%s\n" % (step[1], step[2], step[3])}


EDITS = {"omp": omp}
