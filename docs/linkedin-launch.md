# LinkedIn launch draft

Before posting, replace the bracketed link with the public checkout that contains the demo. On December 7, the repository API and launch branch URL both returned 404 when requested without credentials. Check the link while signed out and run the command from that exact checkout.

## Three-day launch plan for the maintainer

1. **Before the post**, open the intended checkout signed out and run its build-log replay. Use the repository About description to tell a coding-agent user what they get. "Free subagents for Claude Code and Codex that investigate files and return cited findings." Suggested topics include `claude-code`, `codex`, `mcp` and `ai-agents`. Record the starting star count and date. [GitHub repository topics](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/classifying-your-repository-with-topics)
2. **On launch day**, show the missing icon and its source line, then the token comparison. Link directly to the checkout containing the replay. Ask people who try it which task they would delegate and where setup first stopped.
3. **After launch**, compare the star count at 24 hours and seven days with the baseline. In Insights > Traffic, check unique visitors, clones and referring sites. Treat these as separate signals. A clone does not establish a successful delegation. Check the Today and This week views before claiming a Trending appearance. If listed, record the date, time window and any language filter. [Repository traffic](https://docs.github.com/en/repositories/viewing-activity-and-data-for-your-repository/viewing-traffic-to-a-repository) | [GitHub Trending](https://github.com/trending)

Attach the [build-log pilot image](../assets/build-log-pilot-linkedin.png) to the post. Suggested alt text: In one Claude Code build-log pilot, both answers found all three issues. The native run used 169,836 host tokens. Minions used 50,118 host and worker tokens combined, including retries. Billing was unmeasured.

## Post

I built Minions so Claude Code and Codex can hand a focused task to a free worker. One job I wanted to delegate was reading a build log. The main agent needs the failed stage, the missing file and the lines that prove it. The worker can read the log and bring those back while the main agent keeps working.

I tried the same failed build two ways in Claude Code. A native subagent and a Minions worker both found the missing pause icon, the failed asset-manifest stage and the skipped packaging step.

The native run used 169,836 host tokens. Minions used 48,091 host tokens plus 2,027 worker tokens. That’s 70.5% fewer tokens overall in this pilot. Each approach ran once through a free gateway, and the native parent reread the log twice. Billing and plan credits were unmeasured.

You can replay both saved answers and check the cited lines yourself. From the checkout, with Node.js 22 or newer, run

`node bin/free-sidekick.mjs demo --build-log-pilot`

The replay works offline without a provider key. If you’d use this on your own builds, give Minions a star. I’d also like to hear which task you’d hand off first.

[Public checkout link]
