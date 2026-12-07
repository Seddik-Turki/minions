# LinkedIn launch draft

Before posting, replace the bracketed link with the public checkout that contains the demo. On December 7, the repository API and launch branch URL both returned 404 when requested without credentials. Check the link while signed out and run the command from that exact checkout.

## Post

I built Minions so Claude Code and Codex can hand a focused task to a free worker. One job I wanted to delegate was reading a build log. The main agent needs the failed stage, the missing file and the lines that prove it. The worker can read the log and bring those back while the main agent keeps working.

I tried the same failed build two ways in Claude Code. A native subagent and a Minions worker both found the missing pause icon, the failed asset-manifest stage and the skipped packaging step.

The native run used 169,836 host tokens. Minions used 48,091 host tokens plus 2,027 worker tokens. That’s 70.5% fewer tokens overall in this pilot. Each approach ran once through a free gateway, and the native parent reread the log twice. Billing and plan credits were unmeasured.

You can replay both saved answers and check the cited lines yourself. From the checkout, with Node.js 22 or newer, run

`node bin/free-sidekick.mjs demo --build-log-pilot`

The replay works offline without a provider key. If you’d use this on your own builds, give Minions a star. I’d also like to hear which task you’d hand off first.

[Public checkout link]
