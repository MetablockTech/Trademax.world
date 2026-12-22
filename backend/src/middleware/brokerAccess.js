/**
 * Gate for every authenticated Broker Terminal endpoint.
 *
 * The client hides the Broker tab when access is off, but that is cosmetic —
 * this is what actually stops a blocked account from connecting a broker or
 * placing an order by calling the API directly.
 *
 * Staff bypass: admins need /broker/health and have to be able to look at the
 * terminal while supporting a user.
 */
const brokerAccess = require('../services/broker/brokerAccess.service');
const { AppError } = require('../utils/errors');
const { ROLES } = require('../config/constants');

const STAFF = [ROLES.ADMIN, ROLES.SUPER_ADMIN];

const requireBrokerAccess = async (req, res, next) => {
  try {
    if (req.user && STAFF.includes(req.user.role)) return next();

    const allowed = await brokerAccess.resolveAsync(req.user ? req.user.brokerAccess : null);
    if (allowed) return next();

    return next(new AppError(
      'The Broker Terminal is not enabled for your account. Contact support if you need access.',
      403,
      'BROKER_ACCESS_DENIED'
    ));
  } catch (err) {
    return next(err);
  }
};

module.exports = { requireBrokerAccess };
