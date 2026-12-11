# Supported hardware

Printers and kiosk devices that a person has run through the
[printer test checklist](printer-test-checklist.md). Hardware that is not listed may well work:
the kiosk speaks plain ESC/POS over WebUSB and falls back to the browser's print, so most 58 mm and
80 mm USB thermal printers should. "Supported" means someone tested it, on the date shown.

## Ticket printers

| Model | Roll | Connection | Kiosk device and browser | Steps passed | Tested by | Date |
| ----- | ---- | ---------- | ------------------------ | ------------ | --------- | ---- |
| _None tested yet_ | | | | | | |

## Kiosk devices

| Device | OS and browser | Direct print (WebUSB) | Silent browser print | Tested by | Date |
| ------ | -------------- | --------------------- | -------------------- | --------- | ---- |
| _None tested yet_ | | | | | |

## Known limits

- Safari and Firefox have no WebUSB: those devices use the browser's print dialog only.
- Chrome on Android always shows the print dialog; use "Ask the guest".
- iPad: AirPrint printers only, always with the print sheet.
