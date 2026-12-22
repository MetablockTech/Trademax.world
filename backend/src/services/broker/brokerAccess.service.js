/**
 * WHO may use the Broker Terminal.
 *
 * Two layers, the same shape as the routing override (User.riskOverride):
 *   SystemSetting 'brokers.clientAccessDefault'   the platform default
 *   User.brokerAccess  true | false | null        per-user override, null = inherit
 *
 * A default plus a nullable override (rather than a plain boolean per user) is
 * what makes both policies expressible: leave the default ON and block a few
 * accounts, or turn the default OFF and allow a pilot group — without having to
 * write a row for every user either way.
 *
 * Resolution is exposed synchronously as well: User.toSafeJSON needs the answer
 * while building a response body and cannot await, which is what
 * systemSettings.getSettingSync (cache warmed at boot) exists for.
 */
const settings = require('../systemSettings.service');

const KEY = 'brokers.clientAccessDefault';

const defaultAccess = async () => !!(await settings.getSetting(KEY));
const defaultAccessSync = () => !!settings.getSettingSync(KEY);

/**
 * @param {boolean|null|undefined} override  User.brokerAccess
 * @param {boolean} dflt                     platform default
 */
const resolve = (override, dflt) => (typeof override === 'boolean' ? override : !!dflt);

const resolveSync = (override) => resolve(override, defaultAccessSync());
const resolveAsync = async (override) => resolve(override, await defaultAccess());

const setDefault = (value, updatedBy = null) => settings.setSetting(KEY, !!value, updatedBy);

/**
 * Normalise a stored allow-list. Empty (or absent) means EVERY broker — see
 * the note on User.brokerAllowlist for why that beats storing all the codes.
 * @returns {string[]}
 */
const normalizeAllowlist = (list) => (Array.isArray(list)
  ? [...new Set(list.map((c) => String(c || '').toUpperCase()).filter(Boolean))]
  : []);

/**
 * May this user connect this broker?
 * @param {string[]} allowlist  User.brokerAllowlist
 * @param {string} code
 */
const allowsBroker = (allowlist, code) => {
  const list = normalizeAllowlist(allowlist);
  return list.length === 0 || list.includes(String(code || '').toUpperCase());
};

module.exports = {
  KEY,
  defaultAccess,
  defaultAccessSync,
  resolve,
  resolveSync,
  resolveAsync,
  setDefault,
  normalizeAllowlist,
  allowsBroker,
};
