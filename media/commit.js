// The window beside the code, with one commit's details.
'use strict';
{
  const app = document.getElementById('commit-app');
  app.className = 'details';
  app.setAttribute('role', 'main');
  const details = createDetails(app);
  window.addEventListener('message', ({ data }) => details.receive(data));
  host.postMessage({ type: 'ready' });
}
