# Verify a screenshot worker

Use this synthetic table to check a hosted worker after setup. From your own project, save [table.png](./table.png) there. Keep the answer key below out of the worker prompt.

Ask the host to use the route ID from the selected provider’s `guidedSetup.onlyRoute` in `free-sidekick providers compare --guided --vision`. For example, with the Groq vision route connected and the image saved as `table.png`, ask:

```text
Delegate to Minions with onlyRoute groq-vision, images ["table.png"], and compact false. Ask the worker to read the Bravo row under the After column group, report Read and Write, and say blank for an empty cell. Show the worker answer, serving provider and model.
```

**Answer key.** After → Read is `45.1`; After → Write is blank. The zero in Bravo’s Before → Read cell belongs to a different column group. Check both answers and the serving model in the receipt. Image bytes are included in the model request, so a successful visual answer can have an empty `tools` list.
