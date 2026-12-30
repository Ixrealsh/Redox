'use client';

import { cedis } from '@/lib/activity';
import { canCancelRelay, canRebookRelay, formatRelayArrival, formatRelayDeadline, isRelayOrderActive, needsRelayApproval, RELAY_PICKUP_STATUS_TEXT, RELAY_STATUS_TEXT, relayPromisedBy } from '@/lib/relay-shared';
import type { Tone } from '@/lib/order-steps';
import type { Order } from '@/types/product';
import { Block, cx, Facts, Status, ui } from '../../../_ui/kit';
import type { useAsk } from '../../../_ui/Sheet';

const toneOf = (status?: string): Tone =>
  status === 'delivered' || status === 'collected' ? 'good' : status === 'failed' || status === 'returned' || status === 'cancelled' ? 'bad' : status ? 'moving' : 'todo';

/** The Relay Dispatch rider (or pickup point) of one order. */
export function RiderBlock({ order, busy, act, ask, mayBook }: { order: Order; busy: string; act: (name: string, body: Record<string, unknown>) => Promise<boolean>; ask: ReturnType<typeof useAsk>['ask']; mayBook: boolean }) {
  const relay = order.relay!;
  const point = relay.pickup;
  const booked = Boolean(relay.deliveryId);
  const progress = point ? point.status : relay.status;
  const changed = !booked && needsRelayApproval(relay);
  const paid = order.paymentStatus === 'paid';
  const label = booked ? (point ? (point.status ? RELAY_PICKUP_STATUS_TEXT[point.status].label : 'Pickup booked') : relay.status ? RELAY_STATUS_TEXT[relay.status].label : 'Booked') : changed ? 'Price changed' : 'Not booked';
  const eta = formatRelayArrival(relay.eta);
  const canBook = mayBook && paid && !['Cancelled', 'Delivered'].includes(order.status) && (!booked || canRebookRelay(progress));

  const book = () => {
    if (!changed) return void act('rider', { action: 'relayDispatch' });
    ask({
      title: `Book it at ${cedis(relay.newPrice!)}?`,
      body: <><p>The customer paid {cedis(relay.quotedPrice)} for delivery. They are not charged again, so the shop pays the rest.</p>{point && <p>The pickup point’s details may have changed too. Tell the customer.</p>}</>,
      yes: 'Book it', run: () => act('rider', { action: 'relayDispatch', acceptPrice: relay.newPrice })
    });
  };

  return (
    <Block action={<Status label={label} tone={booked ? toneOf(progress) : changed || relay.error ? 'bad' : 'todo'} />} title={point ? 'Pickup point' : 'Rider'}>
      {(changed || (!booked && relay.error)) && <p className={cx(ui.note, ui.noteBad)} style={{ marginBottom: 12 }}>{changed ? `Relay now charges ${cedis(relay.newPrice!)}. The customer paid ${cedis(relay.quotedPrice)}.` : relay.error}</p>}
      {relay.status === 'failed' && relay.failedReason && <p className={cx(ui.note, ui.noteBad)} style={{ marginBottom: 12 }}>{relay.failedReason}</p>}
      <Facts
        rows={[
          [point ? 'Point' : 'Area', point ? point.name : relay.area],
          ['Rider', relay.rider],
          ['Arrives', eta],
          ['Should arrive by', booked && isRelayOrderActive(relay) && !eta ? formatRelayDeadline(relayPromisedBy(relay)) : null],
          ['Collect before', point?.status === 'ready' ? formatRelayDeadline(point.collectBy) : null],
          ['Received by', relay.status === 'delivered' ? relay.receivedBy : null],
          ['GPS address', relay.digital],
          ['Express', relay.urgent ? 'Yes' : null],
          ['Costs', cedis(relay.price ?? relay.quotedPrice)],
          ['Relay number', relay.ref],
          ['Test', relay.test ? 'Yes, no real rider' : null]
        ]}
      />
      {!paid && <p className={cx(ui.help, ui.mt)}>{point ? 'It' : 'The rider'} is booked once the order is paid.</p>}
      {point?.status === 'awaiting_point' && <p className={cx(ui.help, ui.mt)}>Send the parcel to the point, then mark it ready in Relay.</p>}
      <div className={cx(ui.buttons, ui.mt)}>
        {canBook && <button className={cx(ui.btn, ui.main)} disabled={Boolean(busy)} onClick={book} type="button">{busy === 'rider' ? 'Booking…' : changed ? `Book at ${cedis(relay.newPrice!)}` : booked ? 'Book again' : point ? 'Book pickup' : 'Book a rider'}</button>}
        {relay.trackingUrl && <a className={cx(ui.btn, ui.quiet)} href={relay.trackingUrl} rel="noopener noreferrer" target="_blank">See it on the map</a>}
        {booked && mayBook && <button className={cx(ui.btn, ui.quiet)} disabled={Boolean(busy)} onClick={() => act('rider-check', { action: 'relayRefresh' })} type="button">{busy === 'rider-check' ? 'Checking…' : 'Check now'}</button>}
        {booked && mayBook && !point && canCancelRelay(relay.status) && <button className={cx(ui.btn, ui.quiet, ui.risky)} disabled={Boolean(busy)} onClick={() => ask({ title: 'Cancel the rider?', body: <p>You can book another one after.</p>, yes: 'Cancel rider', danger: true, run: () => act('rider-cancel', { action: 'relayCancel' }) })} type="button">Cancel rider</button>}
      </div>
    </Block>
  );
}
