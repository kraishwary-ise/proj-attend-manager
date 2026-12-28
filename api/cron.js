import gateway from './gateway.js';
export default function cron(req, res) {
  req.url = '/api/cron';
  return gateway(req, res);
}
