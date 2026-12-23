// Who a WhatsApp customer is. Most have a phone number (digits with country code). People who use a WhatsApp
// username can hide their number: WhatsApp then gives only an ID for them, like GH.1000000000000001, and
// messages to them go to that ID. Everywhere in the bot, "phone" is one or the other.
const USER_ID = /^[A-Z]{2}\.(?:ENT\.)?[A-Za-z0-9]{1,128}$/;
const PHONE = /^\d{7,15}$/;
export const isUserId = value => USER_ID.test(String(value ?? ''));
export const isCustomer = value => PHONE.test(String(value ?? '')) || isUserId(value);
/** A number in any style becomes digits only; a WhatsApp ID stays as it is; "@name" stays a username. */
export const customerId = value => {
  const v = String(value ?? '').trim();
  return isUserId(v) || /^@[\w.]{3,35}$/.test(v) ? v : v.replace(/\D/g, '');
};
export const cleanUsername = value => String(value ?? '').trim().replace(/^@/, '').slice(0, 40);
/** How the team sees them: +233…, or @username when the number is hidden. */
export const handleOf = ({ phone, username } = {}) => (!isUserId(phone) ? '+' + phone : username ? '@' + username : 'number hidden by WhatsApp');
