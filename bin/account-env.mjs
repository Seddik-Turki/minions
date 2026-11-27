export function accountEnvironment() {
  const env = {};
  for (const k of ['PATH','HOME','USERPROFILE','APPDATA','LOCALAPPDATA','SystemRoot','TEMP','TMP','TMPDIR','XDG_CONFIG_HOME','HTTPS_PROXY','HTTP_PROXY','NO_PROXY'])
    if (process.env[k]) env[k] = process.env[k];
  return env;
}
