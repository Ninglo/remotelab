import { employeeSitePerson } from './employee-site-auth.mjs';
import { readAutomationInventory } from './automation-inventory.mjs';

// This read-only view accepts the existing employee-site login, but each
// row is still subject to the same native automation authorization.
export function createEmployeeAutomationHandler({ personFor=employeeSitePerson, read=readAutomationInventory }={}) {
  return async (req, res, path) => {
    if (path !== '/api/site-automation/inventory') return false;
    const send = (status, value, extra={}) => {
      res.writeHead(status, {'Cache-Control':'private, no-store', Vary:'Cookie, Authorization',
        'Content-Type':'application/json; charset=utf-8', 'X-Content-Type-Options':'nosniff', ...extra});
      res.end(JSON.stringify(value));
    };
    if (req.method !== 'GET') { send(405,{error:'Method not allowed'},{Allow:'GET'}); return true; }
    try {
      const person = await personFor(req,res);
      if (!person?.id || !['feishu','remotelab','muka-sso'].includes(person.auth_kind)) {
        send(401,{error:'请先完成员工登录'}); return true;
      }
      // Never translate the website login to a service credential or grant additional roles.
      send(200,await read({personId:person.id}));
    } catch { send(503,{error:'自动化巡检暂不可用'}); }
    return true;
  };
}
export const handleEmployeeAutomation = createEmployeeAutomationHandler();
