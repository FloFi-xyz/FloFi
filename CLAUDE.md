@AGENTS.md

Claude Code reviewers are generated Read-only twins without shell access.
Give them the base, focused diff, domain report and relevant skill paths.
Main runs commands. See [Claude Code](docs/engineering/CLAUDE-CODE.md).

## Working style

AGENTS.md already sets the plan, scope and test budget. In addition:

- Send a short update when you start a major part, change the plan or launch
  something slow.
- Do not re-run a passing check unless its inputs changed. Do not benchmark or
  compare old and new unless the task is performance or the owner asks. Money,
  wallet, security, privacy, migrations and bugs that are hard to reproduce get
  as much checking as they need.
- Work from the screenshot or sketch the owner sent. What it does not mark stays
  as it is. Say where the sources disagree.
- For UI, the first working version is a draft. Look at it rendered, on mobile and
  desktop, and fix what looks worst. Two rounds at most.
- Think independently. Check what a reviewer, subagent or bot says against the code
  and decide. Another agent's objection alone is no reason to stop. Owner
  instructions, hooks, gates and required reviews still bind.
- Finish with what is still weak or was not checked.
