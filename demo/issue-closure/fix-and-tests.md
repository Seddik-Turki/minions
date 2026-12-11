# Candidate change and test record

- Candidate build C17 changes resolution of CommonJS imports of shared packages in a remote bundle.
- Using the #101 reproduction against the previous build produced a hook error and two React instances. Against C17 the same page rendered and counted one instance.
- The #102 reproduction still failed on C17 when the caller invoked the component as a function. Switching the caller to createElement worked with both builds.
- The #103 reporter has yet to provide a reproduction. The general example suite passed, but its lockfile resolved the previously published plugin instead of C17.
