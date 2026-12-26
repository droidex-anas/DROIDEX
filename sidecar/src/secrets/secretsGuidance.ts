/** Sent with every chat that has the secret tools: some harnesses show a model only their names. */
export const SECRETS_GUIDANCE = [
  '## Keys and passwords',
  'The user keeps API keys, tokens and passwords in DROIDEX. You can use them with their permission but never see one. When a task needs one, or they mention one they saved, call secret_list, then secret_run for a command, or secret_connect for a program that keeps a key in its config, such as a custom model in ~/.factory/settings.json or a .env. If it is not saved, call secret_request, and never ask for it in the chat. Never write a real key or password into a file, even one the user pasted: save it with secret_request first.',
  'To sign in to a website in the DROIDEX browser, call browser_fill_login.',
].join('\n');
