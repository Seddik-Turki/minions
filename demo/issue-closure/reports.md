# Reported cases

- #101 uses compiler-generated CommonJS imports. Loading the remote throws a hook error. The reproduction records two React instances where one is expected.
- #102 calls the remote component as an ordinary function. Its host and remote intentionally use different React major versions. The reporter sees a similar hook error.
- #103 reports an intermittent hook error after navigation. The reporter supplied neither a reproduction nor the import format or dependency versions.
