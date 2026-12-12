# Verify a screenshot worker

Use this synthetic table to check a hosted worker after setup. From your project, run `free-sidekick demo --screenshot`. It creates `minions-screenshot-check.png` and prints the filename and question for the worker. From a checkout install, invoke the same command with `node "/path/to/minions/bin/free-sidekick.mjs" demo --screenshot` while in your project. Keep the answer key below out of the worker prompt.

Ask the host to use the route ID from the selected provider’s `guidedSetup.onlyRoute` in `free-sidekick providers compare --guided --vision`. For example, with the Groq vision route connected, ask:

```text
Delegate to Minions with onlyRoute groq-vision, images ["minions-screenshot-check.png"], and compact false. Ask the worker to read the Bravo row under the After column group, report Read and Write, and say blank for an empty cell. Show the worker answer, serving provider and model.
```

**Answer key.** After → Read is `45.1`; After → Write is blank. The zero in Bravo’s Before → Read cell belongs to a different column group. Check both answers and the serving model in the receipt. Image bytes are included in the model request, so a successful visual answer can have an empty `tools` list.
