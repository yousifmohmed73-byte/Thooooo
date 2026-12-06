
const crypto = require("crypto");

async function redis(command) {
  const r = await fetch(process.env.UPSTASH_REDIS_REST_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.UPSTASH_REDIS_REST_TOKEN}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify(command)
  });
  const d = await r.json();
  if (!r.ok || d.error) throw new Error("Database error");
  return d.result;
}

async function rawBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

module.exports = async (req, res) => {
  if (req.method !== "POST") return res.status(405).send("Method not allowed");

  try {
    const raw = await rawBody(req);
    const received = String(req.headers["x-vodacash-signature"] || "");
    const secret = process.env.DAFTAR_SIGNATURE_SECRET;

    const expected = crypto.createHmac("sha256", secret)
      .update(raw).digest("hex");

    const a = Buffer.from(received);
    const b = Buffer.from(expected);

    if (!received || a.length !== b.length || !crypto.timingSafeEqual(a, b))
      return res.status(401).send("Invalid signature");

    const event = JSON.parse(raw.toString("utf8"));

    if (event.test_mode === true)
      return res.status(200).send("Test ignored");

    const delivery = req.headers["x-vodacash-delivery-id"];
    if (!delivery) return res.status(400).send("Missing delivery ID");

    const first = await redis([
      "SET", `shadowz:webhook:${delivery}`, "1", "NX", "EX", "2592000"
    ]);

    if (first !== "OK") return res.status(200).send("Duplicate");

    if (event.event !== "payment.completed")
      return res.status(200).send("Ignored");

    const key = `shadowz:order:${event.merchant_order_id}`;
    const saved = await redis(["GET", key]);
    if (!saved) return res.status(404).send("Order not found");

    const order = JSON.parse(saved);

    if (order.payment_id !== event.payment_id ||
        Number(order.amount) !== Number(event.amount))
      return res.status(400).send("Order mismatch");

    order.status = "paid";
    order.verified_transaction_id = event.verified_transaction_id || null;
    order.paid_at = new Date().toISOString();

    await redis(["SET", key, JSON.stringify(order), "EX", "2592000"]);

    return res.status(200).send("OK");
  } catch (e) {
    console.error(e);
    return res.status(500).send("Webhook error");
  }
};
