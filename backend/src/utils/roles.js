/**
 * Two kinds of "top" in a multi-broker platform.
 *
 *   isTopAdmin(user)       authority over everyone the user can SEE — the
 *                          SUPER_ADMIN over the platform, a BROKER_ADMIN over
 *                          its own broker. What either of them sees is already
 *                          limited by tenantScope (a BROKER_ADMIN's requests
 *                          run in its tenant's context), so "sees everyone"
 *                          means "everyone in my broker" for a BROKER_ADMIN.
 *   isPlatformAdmin(user)  authority over the PLATFORM — settings every broker
 *                          shares, other brokers, data feeds, instruments.
 *                          SUPER_ADMIN only.
 *
 * Use isTopAdmin where code used to say "role === SUPER_ADMIN → no scoping /
 * allowed"; keep isPlatformAdmin where it means "may change what every broker
 * gets".
 */
const { ROLES } = require('../config/constants');

const isPlatformAdmin = (user) => !!user && user.role === ROLES.SUPER_ADMIN;
const isTopAdmin = (user) => !!user && (user.role === ROLES.SUPER_ADMIN || user.role === ROLES.BROKER_ADMIN);
const isBrokerAdmin = (user) => !!user && user.role === ROLES.BROKER_ADMIN;

module.exports = { isPlatformAdmin, isTopAdmin, isBrokerAdmin };
