@AGENTS.md

Claude Code reviewers are generated Read-only twins without shell access.
Give them the base, focused diff, domain report and relevant skill paths.
Main runs commands. See [Claude Code](docs/engineering/CLAUDE-CODE.md).

## Working style

For the main session. AGENTS.md already sets the plan, scope and test budget.
In addition:

- Send a short update when you start a major part, change the plan or launch
  something slow.
- Do not re-run a passing check unless its inputs changed. Do not benchmark or
  compare old and new performance unless the task is performance or the owner
  asks. The extra checking AGENTS.md allows for sensitive areas also covers bugs
  that are hard to reproduce.
- Work from the screenshot or sketch the owner sent. What it does not mark stays
  as it is. Say where the sources disagree.
- For UI, the first working version is a draft. Look at it rendered, on mobile and
  desktop, and fix what looks worst in what you changed. Two visual passes at
  most. Failing checks still get fixed.
- Think independently. Check what a reviewer, subagent or bot says against the code
  and decide. Fix a confirmed finding or take it to the owner, and say why you
  rejected any other. Another agent's objection alone is no reason to stop. Owner
  instructions, permission denials, hooks, gates and required reviews still bind.
- Finish with what is still weak or was not checked.
