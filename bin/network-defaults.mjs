import {getDefaultAutoSelectFamilyAttemptTimeout, setDefaultAutoSelectFamilyAttemptTimeout} from 'node:net';

const override = process.env.SIDEKICK_CONNECT_ATTEMPT_MS;
const connectAttemptMs = Number(override);
const validTimeout = Number.isInteger(connectAttemptMs) && connectAttemptMs >= 10 && connectAttemptMs <= 2147483647;
export const ignoredAddressTimeoutOverride = Boolean(override) && !validTimeout;
setDefaultAutoSelectFamilyAttemptTimeout(validTimeout ? connectAttemptMs : Math.max(5000, getDefaultAutoSelectFamilyAttemptTimeout()));
