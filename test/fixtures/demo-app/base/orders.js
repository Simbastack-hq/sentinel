const orders = [
  { id: 1, name: 'Design team', dish: 'Lentil soup', status: 'Cooking' },
  { id: 2, name: 'Front desk', dish: 'Garden salad', status: 'Ready' },
  { id: 3, name: 'Workshop', dish: 'Veggie burger', status: 'Cooking' },
];

function addOrder(input) {
  const order = { id: orders.length + 1, name: String(input.name).slice(0, 60), dish: String(input.dish).slice(0, 60), status: 'Cooking' };
  orders.push(order);
  return order;
}
const listOrders = () => orders;

module.exports = { addOrder, listOrders };
