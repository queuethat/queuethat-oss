# Ticket printer test checklist

Run this once per printer model and kiosk device before we call it supported. Record each run in
[Supported hardware](supported-hardware.md): model, connection, device and browser, who ran it,
the date, and pass or fail per step. A failed step is a bug report with a photo of the slip.

The kiosk prints two ways (see [thermal ticket printing](thermal-printing.md)): **direct** ESC/POS
over WebUSB ("Connect printer" in the kiosk's device settings, Chrome and Edge only), and **browser
print** (the print dialog, or silent with `--kiosk-printing`). Test both where the device allows.

## What you need

- The printer, its roll (note 58 mm or 80 mm), USB cable, and the OS driver if browser print is tested.
- A kiosk device: a Windows or Linux mini PC with Chrome, and an Android tablet with Chrome.
- An admin login and a location with two queues: one normal, one with **Number-only tickets** on
  (Admin > Queues > Policies).

## Setup

1. [ ] Admin > Location: set **Ticket paper** to the roll width and a **Ticket footer** with an accented
   word (for example "Merci, à bientôt").
2. [ ] Pair the device as a kiosk (Admin > Devices), open `/kiosk`, enter the code.
3. [ ] Device settings: **Print ticket** = Always.

## Direct printing (WebUSB)

4. [ ] Device settings > **Connect printer**: the browser lists the printer; pick it. The kiosk shows
   "Printer: <name>". If it is not listed, note the USB class the OS reports.
5. [ ] **Test print**: a slip with ticket A000 prints within 3 seconds and the paper is cut (or tears
   cleanly if the model has no cutter).
6. [ ] Check in on the normal queue with a name: the slip shows location, "Ticket", the number in
   large type, the queue, the join time in the location's time zone, a QR code and the footer.
   No guest name or phone appears on the slip.
7. [ ] Scan the QR with a phone: it opens the guest's status page with the same ticket number.
8. [ ] Check in on the number-only queue: the kiosk asks no name, the slip looks the same as step 6.
9. [ ] Accents and symbols in the footer print correctly (no `?` or boxes).
10. [ ] Unplug the printer, check in: the guest still gets the ticket on screen and the kiosk does not
    hang. Plug it back in, reload, check in: printing resumes without pairing again.
11. [ ] Five check-ins in a row, 10 seconds apart: five slips, none merged or cut in the middle.

## Browser printing

12. [ ] Make the printer the OS default. Start Chrome with `--kiosk --kiosk-printing` and open `/kiosk`.
13. [ ] Check in: the slip prints with no dialog, at roll width, with no page margins or header/footer.
14. [ ] Set **Print ticket** = Ask the guest: the confirmation shows "Print my ticket" and it prints once.
15. [ ] On the Android tablet (dialog cannot be skipped): set Ask the guest, print, confirm the dialog
    offers the printer and the slip is the roll width.

## Staff desk

16. [ ] In the staff console, **Add guest** on the number-only queue: no name field, the row shows
    "Number only", and **Print ticket** in the confirmation prints a slip without a QR.

## On the TV board and announcements (number-only queue)

17. [ ] Pair a display. Call the number-only guest: the board shows the ticket number large, no name,
    and the announcement says the ticket and counter only.

## Record

Add a row to [Supported hardware](supported-hardware.md) with the steps that passed. Anything that
failed: open an issue titled "Printer: <model>: <step>" with the photo, and leave the model out of
the supported list until it passes.
