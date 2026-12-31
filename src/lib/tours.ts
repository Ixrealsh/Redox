/**
 * Short tours of the admin's pages: what to point at, and one plain sentence
 * about it. A stop whose part is not on the screen (no permission, nothing
 * there yet) is left out, so everyone is shown only what they can use.
 *
 * `at` is the data-tour name on the part itself.
 */
export interface TourStop {
  at: string;
  title: string;
  text: string;
}

interface Tour {
  /** The page it belongs to. ':id' stands for anything. */
  path: string;
  /** Simple pages wait to be asked. The harder ones start by themselves, once per person. */
  auto: boolean;
  stops: TourStop[];
}

const tours = {
  home: {
    path: '/admin', auto: true,
    stops: [
      { at: 'places', title: 'Your pages', text: 'Everything you can open is here. A number means something waits for you.' },
      { at: 'pack', title: 'Print from here', text: 'One tap prints the slip and starts the packing.' },
      { at: 'needs', title: 'What needs you', text: 'Do these first. When the list is empty, all is done.' },
      { at: 'find', title: 'Find anything', text: 'Type an order number, a name, a product, or a job like “print”.' },
      { at: 'help', title: 'Lost on a page?', text: 'Tap here, on any page, and you are shown around.' }
    ]
  },
  orders: {
    path: '/admin/orders', auto: true,
    stops: [
      { at: 'order-tabs', title: 'Where each order is', text: 'To pack, then Packing, then Sent, then Delivered.' },
      { at: 'order-row', title: 'Tap an order', text: 'It opens right here, with everything about it. Tap again to close it.' },
      { at: 'order-status', title: 'Move it anywhere', text: 'Pick any step, any time. It asks first when a text goes out or money is missing.' },
      { at: 'quick', title: 'The next job, in one tap', text: 'This button always does the next step.' },
      { at: 'choose', title: 'Many at once', text: 'Tick some orders. A bar comes up to mark them sent, move them or print them.' }
    ]
  },
  order: {
    path: '/admin/orders/:id', auto: true,
    stops: [
      { at: 'next', title: 'Move it from here', text: 'Pick any step in the list, or press the button for the next one.' },
      { at: 'edit-order', title: 'Something wrong in it?', text: 'Change the pieces, the customer, a charge or the discount. It works after it is delivered too.' },
      { at: 'reprint', title: 'Print it again', text: 'As many times as you need. Nothing else changes.' },
      { at: 'payment', title: 'The money', text: 'If it is paid, how, and who confirmed it.' },
      { at: 'history', title: 'Who did what', text: 'Every step is written down with a name and a time.' }
    ]
  },
  sale: {
    path: '/admin/orders/new', auto: true,
    stops: [
      { at: 'sale-steps', title: 'Three small steps', text: 'What they buy, who they are, and how they pay.' },
      { at: 'shelf', title: 'Tap a product', text: 'Then choose the colour and size. What sells most comes first.' },
      { at: 'sale-foot', title: 'This button guides you', text: 'It says what is still missing. When it says Next, go on.' }
    ]
  },
  'sale-pay': {
    path: '/admin/orders/new', auto: true,
    stops: [
      { at: 'pay', title: 'How do they pay?', text: '“Paid already” only when the money is with you. “Ask for MoMo” sends a request to their phone.' },
      { at: 'sale-foot', title: 'Then save it', text: 'You can print the slip right after.' }
    ]
  },
  products: {
    path: '/admin/products', auto: true,
    stops: [
      { at: 'stock', title: 'Change the stock here', text: 'Type how many are left and save. You don’t have to open the product.' },
      { at: 'product-tabs', title: 'See what needs work', text: 'What is running low, sold out or waiting for an OK has its own list.' }
    ]
  },
  product: {
    path: '/admin/products/:id', auto: true,
    stops: [
      { at: 'colour', title: 'One box for each colour', text: 'Its name, its photos and its sizes stay together.' },
      { at: 'sizes', title: 'How many are left', text: 'Leave it empty if you don’t count them. 0 means sold out.' },
      { at: 'add-colour', title: 'More colours', text: 'A new box opens with the same sizes already in it.' },
      { at: 'ready', title: 'Save it here', text: 'This button says what is still missing.' },
      { at: 'showing', title: 'In the shop or not', text: 'Hide it any time. Nothing is lost.' }
    ]
  },
  approvals: {
    path: '/admin/approvals', auto: true,
    stops: [
      { at: 'approval', title: 'Look at it first', text: 'The photos, the price, the sizes, and who added it. Customers can’t see it yet.' },
      { at: 'approval-answer', title: 'Yes or no', text: 'Approve puts it in the shop at once. Send back asks what to fix and tells them.' }
    ]
  },
  chats: {
    path: '/admin/chats', auto: true,
    stops: [
      { at: 'chat-state', title: 'Is the bot working?', text: 'See if it is online, and how many people wait for you.' },
      { at: 'chat-tabs', title: 'Inbox and Teach', text: 'Answer people in Inbox. In Teach, tell the bot what it should know.' }
    ]
  },
  homepage: {
    path: '/admin/homepage', auto: true,
    stops: [
      { at: 'home-tabs', title: 'Two things to choose', text: 'The big picture on top, and which products show first.' },
      { at: 'home-tool', title: 'Tap, then save', text: 'Customers see nothing new until you press Save.' }
    ]
  },
  delivery: {
    path: '/admin/delivery', auto: true,
    stops: [
      { at: 'delivery-tabs', title: 'One tab for each way', text: 'Places and prices, store pickup, riders, and what checkout offers.' },
      { at: 'delivery-tool', title: 'It counts at once', text: 'What you change here, customers see right away.' }
    ]
  },
  discounts: {
    path: '/admin/discounts', auto: true,
    stops: [
      { at: 'discount-ideas', title: 'Start from an idea', text: 'Each one is filled in for you, with amounts that fit your own orders.' },
      { at: 'discount-new', title: 'Make one here', text: 'Pick an idea, change what you like, and start it.' },
      { at: 'discount-row', title: 'Tap to change it', text: 'You also see how often it was used.' },
      { at: 'discount-share', title: 'Tell people', text: 'It writes the message. Send it on WhatsApp, or as a text.' },
      { at: 'discount-switch', title: 'Stop it any time', text: 'Off counts at once. You can switch it on again.' }
    ]
  },
  discount: {
    path: '/admin/discounts/new', auto: true,
    stops: [
      { at: 'discount-kind', title: 'What they get', text: 'Percent, cedis, free pieces or free delivery. Cedis can come off every piece, or once per order.' },
      { at: 'discount-need', title: 'What they must buy', text: 'Ask for a little more than people usually spend, and orders get bigger.' },
      { at: 'discount-limits', title: 'Keep it safe', text: 'Give it an end, or a number of orders, so it can’t cost more than you want.' },
      { at: 'discount-check', title: 'See it before it starts', text: 'What customers read, and what it would have cost on your own past orders.' }
    ]
  },
  texts: {
    path: '/admin/texts', auto: true,
    stops: [
      { at: 'text-who', title: 'Who gets it', text: 'The number beside a group is how many people that is.' },
      { at: 'text-words', title: 'Keep it short', text: 'Over 160 letters costs double. {name} becomes their first name.' },
      { at: 'text-send', title: 'See the cost first', text: 'It says how many texts it uses, then asks once more before anything goes out.' },
      { at: 'text-saved', title: 'Bring your own numbers', text: 'Import a file once. The numbers stay here for every time you text.' }
    ]
  },
  team: {
    path: '/admin/team', auto: true,
    stops: [
      { at: 'invite', title: 'Invite by email', text: 'You get a private link to send them. It works once, and only with that email.' },
      { at: 'person', title: 'Tap a person', text: 'Change what they can do, or take them off. It counts at once.' }
    ]
  },
  activity: {
    path: '/admin/activity', auto: false,
    stops: [
      { at: 'people', title: 'Pick a person', text: 'Then you see only what they did.' },
      { at: 'history', title: 'A mistake?', text: 'Press Undo beside a change, up to 30 days later.' }
    ]
  },
  report: {
    path: '/admin/report', auto: false,
    stops: [
      { at: 'days', title: 'Choose the days', text: 'Everything below follows it.' },
      { at: 'workers', title: 'What each person did', text: 'Sales, packing, payments and products, by name.' }
    ]
  },
  settings: {
    path: '/admin/settings', auto: true,
    stops: [
      { at: 'sms', title: 'Texts cost money', text: 'Switch off the ones you don’t need, or set the most for one day.' },
      { at: 'alerts', title: 'Alerts are free', text: 'Choose who gets them: nobody, only you, or the team.' },
      { at: 'this-phone', title: 'Turn them on here', text: 'Each person does this once, on their own phone.' }
    ]
  }
} satisfies Record<string, Tour>;

export type TourKey = keyof typeof tours;
export const TOURS: Record<TourKey, Tour> = tours;

/** Stands for every tour: this person wants none of them to start alone. */
export const NO_TOURS = 'all';
export const isTourKey = (key: unknown): key is TourKey => typeof key === 'string' && Object.hasOwn(TOURS, key);

/** The tour of a page, or none. A page with its own name ("/orders/new") wins over ":id". */
export function tourFor(path: string): TourKey | null {
  const keys = Object.keys(TOURS) as TourKey[];
  const exact = keys.find((key) => TOURS[key].path === path);
  if (exact) return exact;
  // Adding a product uses the same form as changing one.
  return keys.find((key) => TOURS[key].path.endsWith('/:id') && new RegExp(`^${TOURS[key].path.replace(':id', '[^/]+')}$`).test(path)) ?? null;
}
