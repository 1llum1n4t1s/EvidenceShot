# Privacy Policy

## Overview

EvidenceShot does not sell personal data or use it for advertising, and never transmits your captures or page content anywhere.

All capture processing is performed locally inside the user's browser for the purpose of capturing the currently active tab and saving the resulting image to the user's local download destination.

The only outbound transmission happens when you submit the contact form yourself (see "Contact form").

## Permissions Used

### activeTab

Used to capture the currently active tab when the user explicitly starts a capture from the popup.

### storage

Used to save local extension settings such as image format, timestamp options, timestamp size, capture mode, and footer text\. It also keeps a history of the last 50 captures on your device (time, result, file name, format, page count, download IDs, clipboard result, and failure message). The history is not sent anywhere. File names can contain the site's host name.

### scripting

Used to inject the capture control script into the current tab only when a capture is started.

### offscreen

Used to compose captured slices, apply timestamps, and prepare the final image without disturbing the visible page.

### downloads

Used to save the generated screenshot file through Chrome's download system.

### clipboardWrite

Used to copy the generated screenshot image to the clipboard when the user enables that option.

## Keyboard Shortcut

A `commands` entry registers `Ctrl+Shift+Y` (macOS: `Command+Shift+Y`) so the user can capture the current tab from the keyboard. Shortcut captures are user-initiated, run only within the `activeTab` grant, and never transmit data externally.

### host_permissions (support.kagayoi.com)

Used to verify the contact email, submit inquiries, and receive the submission result. No request is made unless you submit the form.

## Data Handling

- Screenshot data is processed locally within the extension runtime
- Settings are stored locally using Chrome extension storage
- No screenshot content is uploaded to any remote service
- Clipboard copy runs locally only, and the extension does not read clipboard contents
- No analytics, tracking, or advertising SDKs are included

## Contact form

Only when you press "Contact support" in the settings popup and submit the form does the extension send the following to Kagayoi Support (`https://support.kagayoi.com`). No such request happens unless you press the button.

- The email address, optional name, inquiry category, subject, and message you entered
- Product ID, extension version, and locale
- Browser type and version, OS type and version, and CPU architecture (used to investigate issues and respond to inquiries; on Firefox, only if you allow it)

On first use, the six-digit code delivered by email is sent to Kagayoi Support to verify you. After verification, Kagayoi Support stores the inquiry and replies so that you and support staff can access them. Your captures, the content of pages you browse, and your capture settings are never sent.

So that your input survives the popup closing while you check your email for the code, the unsent form (name, email address, category, subject, and message), the verified email address or the one a code was requested for, the request time, and a key that prevents duplicate submissions are kept temporarily in the browser's `storage.session` (in memory). Saving the draft sends nothing anywhere. The draft is removed when the inquiry is sent successfully, when the name, email, subject, and message fields are all cleared, when the form is opened while verified as a different account than when it was saved, or when the browser is closed or the extension is reloaded. The verification code and authentication token are not part of the draft.

## Chrome Web Store Limited Use requirements

EvidenceShot's use of user data complies with the Chrome Web Store User Data Policy, including the Limited Use requirements. Use is limited to providing and maintaining the extension and to technical support explicitly requested by the user. The data is not used for advertising, profiling, or sale. Support staff access inquiry content only when the user chooses to submit it and only as needed to respond.

## Contact

For questions about privacy, contact us through the "Contact support" button in the settings popup or on GitHub Issues (https://github.com/1llum1n4t1s/EvidenceShot/issues).
