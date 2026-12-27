// The length and kind that serve-sim puts before each video frame.
const ENVELOPE_BYTES = 5;
// Enough to keep the encoder busy while a frame is on its way, and no more, so
// that what the user sees is never an old picture.
const MAX_UNSEEN = 3;

/**
 * Sends the screen to a pane until it closes the port. The pane answers each
 * frame, and while it is behind the encoder waits here and then goes on with
 * the newest picture, so nothing it was sent has to be dropped.
 */
export function streamScreen(capture, port) {
  let unseen = 0;
  let resume = () => {};
  let isClosed = false;
  let subscription = Promise.resolve(() => {});

  const send = async (kind, data) => {
    if (isClosed) return;
    port.postMessage({ kind, data });
    unseen += 1;
    if (unseen < MAX_UNSEEN) return;
    await new Promise((resolve) => {
      resume = resolve;
    });
  };
  // Each frame is copied out, because the encoder writes the next over it and
  // sending a view would send all of the encoder's memory.
  const sendVideo = ({ data, isDescription, isKeyframe }) => {
    const kind = isDescription ? 'config' : isKeyframe ? 'key' : 'delta';
    return send(kind, data.slice(ENVELOPE_BYTES));
  };
  const sendJpeg = ({ data }) => send('jpeg', data.slice());

  const follow = (subscribe) => {
    subscription = subscription.then(async (unsubscribe) => {
      await unsubscribe();
      return isClosed ? () => {} : subscribe();
    });
    return subscription;
  };

  return new Promise((resolve, reject) => {
    port.on('message', ({ data }) => {
      if (data === 'jpeg') {
        follow(() => capture.subscribeMjpeg(sendJpeg)).catch(reject);
        return;
      }
      unseen -= 1;
      resume();
    });
    port.on('close', () => {
      isClosed = true;
      resume();
      follow().then(() => resolve(), reject);
    });
    port.start();
    follow(() => capture.subscribeAvcc(sendVideo)).catch(reject);
  });
}
