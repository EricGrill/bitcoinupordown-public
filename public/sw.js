self.addEventListener("push", (event) => {
  let payload = { title: "Bitcoin Up or Down", body: "Open the site for the 9:00 AM Eastern ritual." };
  try {
    if (event.data) payload = { ...payload, ...event.data.json() };
  } catch {
    // Keep the fallback copy if the payload is not JSON.
  }
  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      data: payload,
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(self.clients.openWindow("/"));
});
