# ReviewLoop for VS Code and Cursor

Start a review of the branch you have open, follow it, answer questions, look at the changes and apply the result. The work is done by the ReviewLoop daemon on this machine, which goes on when you close the editor.

ReviewLoop must be installed. If the command `reviewloop` is not on your PATH, set `reviewloop.command` in your user settings.

- A review sends code of the repository to OpenAI and Anthropic. You are asked once for each repository.
- Your files change only when you apply a result.
- Off in workspaces that you do not trust. Remote workspaces are not tested.
