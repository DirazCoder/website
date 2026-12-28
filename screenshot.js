'use strict';

// Take a screenshot: one frame from getDisplayMedia, then sharing stops
// immediately. The frame is attached to the message box as a PNG.
// Works only on localhost or HTTPS; cancelling the picker is a non-error.

(function ScreenshotInit() {

    function getComms() {
        if (window.Comms) return window.Comms;
        try { return typeof Comms !== 'undefined' ? Comms : null; } catch { return null; }
    }

    function toast(message, kind) {
        getComms()?.showToast?.(message, kind);
    }

    // Real capture pieces (injected as parameters in tests).
    async function defaultGetStream() {
        if (!navigator.mediaDevices || typeof navigator.mediaDevices.getDisplayMedia !== 'function') {
            throw Object.assign(new Error('Screen capture needs localhost or HTTPS.'), { name: 'NotSupportedError' });
        }
        // Prefer the current tab; the browser still shows its own picker.
        return navigator.mediaDevices.getDisplayMedia({
            video: { displaySurface: 'browser' },
            audio: false
        });
    }

    async function defaultGrabFrame(stream) {
        const video = document.createElement('video');
        video.muted = true;
        video.playsInline = true;
        video.srcObject = stream;
        // Play can reject in headless sessions; the frame wait below races a
        // timeout so a silent stream can never hang the capture.
        await Promise.race([video.play().catch(() => {}), new Promise(r => setTimeout(r, 500))]);
        await new Promise(resolve => {
            let done = false;
            const finish = () => { if (!done) { done = true; resolve(); } };
            if (typeof video.requestVideoFrameCallback === 'function') {
                video.requestVideoFrameCallback(() => finish());
            }
            setTimeout(finish, typeof video.requestVideoFrameCallback === 'function' ? 500 : 120);
        });
        const canvas = document.createElement('canvas');
        canvas.width = video.videoWidth || 1280;
        canvas.height = video.videoHeight || 720;
        canvas.getContext('2d').drawImage(video, 0, 0);
        video.srcObject = null;
        const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
        if (!blob) throw new Error('The screenshot frame could not be read.');
        return blob;
    }

    function defaultAttach(blob) {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
        const file = new File([blob], `screenshot-${stamp}.png`, { type: 'image/png' });
        const comms = getComms();
        if (!comms) throw new Error('The chat is not ready.');
        comms.queueFile(file);
    }

    // Orchestration: get stream -> one frame -> attach. The stream is stopped
    // immediately after the frame grab, success or not. Cancelling the picker
    // returns { cancelled: true } without any toast noise beyond one notice.
    async function takeScreenshot({ getStream = defaultGetStream, grabFrame = defaultGrabFrame, attach = defaultAttach } = {}) {
        let stream;
        try {
            stream = await getStream();
        } catch (error) {
            if (error && (error.name === 'NotAllowedError' || error.name === 'AbortError' || error.name === 'NotFoundError')) {
                toast('Screenshot cancelled.');
                return { cancelled: true };
            }
            toast(`Screenshot failed: ${error.message}`, 'error');
            return { cancelled: true, error: error.message };
        }
        try {
            const blob = await grabFrame(stream);
            attach(blob);
            toast('Screenshot attached.');
            return { attached: true };
        } catch (error) {
            toast(`Screenshot failed: ${error.message}`, 'error');
            return { cancelled: true, error: error.message };
        } finally {
            // Stop sharing at once, whatever happened above.
            stream.getTracks().forEach(track => track.stop());
        }
    }

    function init() {
        if (window.PlusMenu?.register) {
            window.PlusMenu.register({
                id: 'screenshot',
                label: 'Take a screenshot',
                onSelect: () => void takeScreenshot()
            });
        }
    }

    window.Screenshot = {
        takeScreenshot,
        init,
        _defaultGetStream: defaultGetStream,
        _defaultGrabFrame: defaultGrabFrame,
        _defaultAttach: defaultAttach
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
