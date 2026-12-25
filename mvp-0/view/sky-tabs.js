import { inquiryMessage, mergeInquiryMessage } from './sky-ingest.ts';

// Explicitly opt in on each tab. A hello gets one snapshot; receives never echo.
export function linkTabs(panel, signal, current, apply, activity) {
  const button = panel.querySelector('#linkTabs');
  const status = panel.querySelector('#tabStatus');
  let channel;
  function send(hello = false) {
    if (!channel) return;
    try {
      const packet = inquiryMessage(current());
      channel.postMessage({ ...packet, hello });
      status.textContent = `Linked · offered ${packet.notes.length} landed note(s) · no delivery confirmation`;
    } catch (error) { status.textContent = error.message; }
  }
  function stop() {
    channel?.close(); channel = undefined;
    button.textContent = 'Link tabs'; button.setAttribute('aria-pressed', 'false');
    status.textContent = 'Tab sync off';
  }
  button.disabled = typeof BroadcastChannel !== 'function';
  button.onclick = () => {
    if (channel) { stop(); activity('Tab sync off'); return; }
    try {
      const root = current().rootCid;
      const session = new BroadcastChannel(`aesa-sky-inquiry-v1:${root}`);
      channel = session;
      session.onmessage = ({ data }) => {
        if (signal.aborted || channel !== session) return;
        try {
          const before = current(), after = mergeInquiryMessage(before, data);
          if (after !== before) apply(before, after, 'tab');
          if (data.hello === true) send();
          status.textContent = `Linked · another tab checked in · ${after.nodes.length - before.nodes.length} new · ${new Date().toLocaleTimeString()}`;
        } catch (error) { status.textContent = `Ignored update: ${error.message}`; }
      };
      button.textContent = 'Unlink tabs'; button.setAttribute('aria-pressed', 'true');
      activity('Tab sync on · this browser only');
      send(true);
    } catch (error) { stop(); status.textContent = error.message; }
  };
  signal.addEventListener('abort', stop, { once:true });
  return { send };
}
