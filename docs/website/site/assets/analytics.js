/* global document, window, URL */

export async function track(name, props) {
  try {
    await window.umami?.track(name, props);
  } catch {
    // Analytics availability must not affect navigation or clipboard feedback.
  }
}

function normalizeDomain(hostname) {
  return hostname.replace(/\.$/, '').replace(/^www\./, '');
}

document.addEventListener(
  'click',
  (event) => {
    const link = event.target?.closest?.('a[href]');
    if (!link) return;

    const { ctaLocation, ctaTarget } = link.dataset;
    if (ctaLocation && ctaTarget) {
      void track('cta_click', { location: ctaLocation, target: ctaTarget });
    }

    let destination;
    try {
      destination = new URL(link.getAttribute('href'), link.baseURI);
    } catch {
      return;
    }

    if (destination.protocol === 'mailto:' && destination.pathname.toLowerCase() === 'hello@verity.build') {
      void track('contact_click', { channel: 'email' });
    }

    if (destination.protocol === 'https:' || destination.protocol === 'http:') {
      const domain = normalizeDomain(destination.hostname);
      if (domain !== normalizeDomain(window.location.hostname)) {
        void track('outbound_click', { domain });
      }
    }
  },
  { capture: true },
);
