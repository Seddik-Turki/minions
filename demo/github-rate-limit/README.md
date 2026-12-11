# Find callers affected by a GitHub API upgrade

The 2026-03-10 version of GitHub's REST API removes the top-level `rate` field from the response to `GET /rate_limit`. A team moving to that version needs to find callers that still read it. Callers already reading `resources.core` can keep doing so. [GitHub breaking changes](https://docs.github.com/en/rest/about-the-rest-api/breaking-changes?apiVersion=2026-03-10#version-2026-03-10)

From the consumer checkout, save the output of this Python 3 script to a new file. Replace the path with the location of your Minions checkout.

```sh
python "/path/to/minions/demo/github-rate-limit/contract.py" > rate-limit-contract.txt
```

The script fetches two public specifications pinned to the same Git revision (29,013,000 bytes combined), follows the successful response's schema reference, and prints the declarations for the two fields. Open the output before continuing. Both fields refer to the rate-limit schema in the old contract. Only `resources.core` does in the new contract.

### Try a real caller

The pinned Cloud Foundry installer reads the rate-limit endpoint, then uses the remaining request count to decide whether to install the CredHub CLI. To review the effect of opting into the new API version, save its eight-line excerpt as text and run the existing Minions checker from the same directory. The helper fetches source code as data. [Cloud Foundry installer, lines 461–468](https://github.com/cloudfoundry/cli-workstation/blob/de490894082b947a300fc7acdbe8eebe2d647e63/install-ubuntu.sh#L461-L468)

```sh
python "/path/to/minions/demo/github-rate-limit/contract.py" --example-caller > rate-limit-caller.txt
node "/path/to/minions/bin/free-sidekick.mjs" upgrade-check rate-limit-caller.txt "GitHub REST 2026-03-10" --guide-file rate-limit-contract.txt --local
```

The checker needs a connected local worker for this invocation. Check its finding against upstream line 461: the response from this endpoint feeds a `jq` lookup of `.rate.remaining`. For the new version the lookup becomes `.resources.core.remaining`. Preserve the decision on line 462 by testing both zero remaining requests (skip the install) and a positive count (take the install branch). The excerpt contains no version header; this example assesses a proposed migration.

For a second caller, run the same check with a different excerpt:

```sh
python "/path/to/minions/demo/github-rate-limit/contract.py" --example-caller gh-contributions > contributions-caller.txt
node "/path/to/minions/bin/free-sidekick.mjs" upgrade-check contributions-caller.txt "GitHub REST 2026-03-10" --guide-file rate-limit-contract.txt --local
```

Here the expected finding is **no field change needed**. The script requests `rate_limit` on line 795 and already reads `.resources.core.remaining` on line 798. This checks whether the review follows the response through a local variable before suggesting an edit. [Pinned gh-contributions caller](https://github.com/d12frosted/environment/blob/afc49e9dda9f9893a0f2005d9140b0e333e6c944/bin/gh-contributions#L793-L801)

### Check your own callers

Find candidate callers locally. Use the names of any SDK wrappers or aliases in your project to extend the search.

```sh
rg -n '/rate_limit|rateLimit\.get|rate\.remaining|resources\.core' .
```

For a caller whose intent needs checking, ask your host agent:

```text
Use Minions to review this caller against rate-limit-contract.txt for GitHub REST 2026-03-10. Give the worker the contract excerpt and the candidate source file. Trace where the response comes from. Cite the endpoint or SDK call and the field access. Mark a caller affected only if it reads the removed top-level rate field from this response. Mark ambiguous matches unresolved and give the next check. For each affected caller, suggest one regression test. Leave the code unchanged.
```

For example, a caller that reads `response.data.rate.remaining` after requesting this endpoint needs to read `response.data.resources.core.remaining`. Test it with a 200 response containing `resources.core.remaining: 0` and no top-level `rate`. A caller that already reads the nested field needs no change for this removal. A variable named `rate` from an unrelated function needs provenance before anyone proposes an edit.
