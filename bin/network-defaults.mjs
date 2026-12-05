import {getDefaultAutoSelectFamilyAttemptTimeout, setDefaultAutoSelectFamilyAttemptTimeout} from 'node:net';

const connectAttemptMs = Number(process.env.SIDEKICK_CONNECT_ATTEMPT_MS);
const validTimeout = Number.isInteger(connectAttemptMs) && connectAttemptMs >= 10 && connectAttemptMs <= 2147483647;
setDefaultAutoSelectFamilyAttemptTimeout(validTimeout ? connectAttemptMs : Math.max(5000, getDefaultAutoSelectFamilyAttemptTimeout()));
