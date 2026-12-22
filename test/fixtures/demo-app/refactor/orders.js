const orders = [
  { id: 1, name: 'Design team', dish: 'Lentil soup', status: 'Cooking' },
  { id: 2, name: 'Front desk', dish: 'Garden salad', status: 'Ready' },
  { id: 3, name: 'Workshop', dish: 'Veggie burger', status: 'Cooking' },
];

const clip = (value) => String(value).slice(0, 60);
const nextId = () => orders.length + 1;

function addOrder({ name, dish }) {
  const order = { id: nextId(), name: clip(name), dish: clip(dish), status: 'Cooking' };
  orders.push(order);
  return order;
}
const listOrders = () => orders;

module.exports = { addOrder, listOrders };
