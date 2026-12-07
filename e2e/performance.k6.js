import http from 'k6/http';
import { check, sleep } from 'k6';

export const options = {
  cloud: { name: 'Homeostasis Simulator - deployed homepage' },
  vus: 3,
  duration: '30s',
  thresholds: {
    checks: ['rate==1'],
    http_req_failed: ['rate<0.01'],
    http_req_duration: ['p(95)<2000'],
  },
};

export default function () {
  const response = http.get(__ENV.SIMULATOR_URL + '/');
  check(response, {
    'homepage returns HTTP 200': (r) => r.status === 200,
    'homepage contains simulator title': (r) => r.body?.includes('Homeostasis Simulator'),
  });
  sleep(1);
}
