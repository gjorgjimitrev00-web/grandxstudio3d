# Macedonian order emails

The store sends a Macedonian confirmation when an order enters `CONFIRMED`, and
a shipment notification when it enters `SHIPPED`. The sender and reply address
are `contact@grandxstudio3d.com`. Email includes the frozen order number, item
names, quantities, selections, totals and recorded payment state. Internal notes,
guest receipt tokens and customer delivery addresses are not included.

## Hostinger setup

In the Node.js app's Environment Variables, set these server-only values:

```dotenv
SMTP_HOST=smtp.hostinger.com
SMTP_PORT=465
SMTP_USER=contact@grandxstudio3d.com
SMTP_PASSWORD=your-mailbox-password
SMTP_FROM=contact@grandxstudio3d.com
```

`SMTP_HOST`, `SMTP_PORT` and `SMTP_FROM` default to the values above. The only
required additions for this mailbox are `SMTP_USER` and `SMTP_PASSWORD`.
Use the mailbox password, not the Hostinger account password. Do not commit it,
put it in a browser setting, or prefix it with `NEXT_PUBLIC_`. `SMTP_FROM` must
match the authenticated mailbox. Hostinger Email supports implicit TLS on port
465 and STARTTLS on 587; this app requires encryption on both.

Deploy with the existing `npm run deploy:build` command. The additive
`202612110001_order_email_notifications` migration creates the notification table.
Changing environment variables requires a restart/redeploy. Keep the domain's
email DNS configured as shown in hPanel, including SPF and DKIM.

Reference: [Hostinger Email settings](https://www.hostinger.com/support/1575756-how-to-get-email-account-configuration-details-for-hostinger-email/).

## Admin workflow

For a diagnostic without changing a real order, use **Admin → Settings →
Проверка на е-пошта → Испрати тест-порака**. It sends one clearly labelled
Macedonian test through the same SMTP transport to `contact@grandxstudio3d.com`.
The destination and content cannot be changed by a request. It requires admin
sign-in and same-origin access, is rate limited across admins, and never retries
automatically. Check the mailbox before attempting another test if the result
is uncertain. A successful result means the SMTP server accepted it, not that
inbox delivery is independently verified.

Open **Admin → Orders → an order**. Change the status to `CONFIRMED` or `SHIPPED`
and save. The **Е-пораки до купувачот** panel reports the result and offers a retry
for a failed message. Saving notes or the same status again does not create a
second notification. Orders confirmed before this release are not backfilled.

A new manual order entered as `CONFIRMED`, or an accepted event quote that creates
a confirmed order, also queues one confirmation. Manual orders without an email
are skipped. Historical orders entered directly as `DELIVERED` send no message.
Pickup orders do not send shipment notifications. Standalone custom-print and
frame requests retain their separate request-status workflow; this release
applies to the shop's Orders system, including manual and converted event orders.

The SMTP password is never returned to the admin page. The configuration notice
checks whether settings are present and well formed, not whether the password is
correct. **Испратена до поштенскиот сервер** means SMTP accepted the message;
it does not prove inbox delivery or reading. Check the first genuine customer's
notification result and your mailbox's bounce messages after deployment.

## Delivery and recovery

The notification snapshot is saved in the same MySQL transaction as the status
change. SMTP runs only after that transaction commits. A conditional claim and
unique order/type key prevent concurrent saves from sending duplicate messages.
An SMTP error never rolls the order status back.

The current long-running Hostinger Node server checks pending work every minute
through Next.js instrumentation. Confirming/shipping also attempts immediate
delivery. A server restart resumes pending work. A serverless deployment would
need a dedicated queue worker or scheduler instead of this interval.

Explicit temporary SMTP rejections and proven connection-setup failures retry
with backoff, up to five attempts. Permanent rejections and login failures need
an admin retry after the cause is corrected. Missing configuration leaves
messages pending. Cancelled, delivered and superseded confirmations are skipped
before sending, so old notifications are not replayed after a delayed setup.

A connection lost after message submission can mean the server received the
email but its acknowledgement was lost. Such sends become `UNKNOWN`, as do
interrupted `SENDING` claims after ten minutes. They never retry automatically;
the admin must explicitly confirm another attempt after checking. SMTP cannot
guarantee exactly-once delivery across these ambiguous network failures.

No emails are sent during builds or database migrations. SMTP has a 60-second
absolute send limit, verified TLS certificates, bounded connection timeouts and
no URL/file attachments or remote-content loading. Stored failure messages are
generic Macedonian text and never contain raw SMTP credentials or diagnostics.
