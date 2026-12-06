
const crypto = require("crypto");
const catalog = require("./catalog");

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

module.exports = async (req, res) => {
  if (req.method !== "POST")
    return res.status(405).json({ success: false });

  try {
    const { items, customer_phone } = req.body || {};
    if (!Array.isArray(items) || !items.length)
      return res.status(400).json({ success: false, message: "طلب غير صحيح" });

    let amount = 0;
    const safeItems = [];

    for (const item of items) {
      const p = catalog[String(item.sku)];
      const qty = Number(item.qty);
      if (!p || !Number.isInteger(qty) || qty < 1 || qty > 20)
        return res.status(400).json({ success: false, message: "منتج غير صحيح" });

      amount += p.price * qty;
      safeItems.push({ sku: item.sku, name: p.name, qty, unit_price: p.price });
    }

    const orderId = "SZ-" + crypto.randomUUID();
    const site = process.env.SITE_URL;

    const r = await fetch("https://daftarcash.com/api/v1/payments/create/", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Merchant-Key": process.env.DAFTAR_API_KEY
      },
      body: JSON.stringify({
        amount,
        merchant_order_id: orderId,
        redirect_url: `${site}/?payment=return&order=${orderId}`,
        cancel_url: `${site}/?payment=cancel&order=${orderId}`,
        customer_phone,
        lang: "ar"
      })
    });

    const data = await r.json();
    if (!r.ok || !data.success || !data.data?.payment_id)
      return res.status(502).json({ success: false, message: data.message || "فشل إنشاء الفاتورة" });

    const order = {
      order_id: orderId,
      payment_id: data.data.payment_id,
      amount: Number(data.data.amount ?? amount),
      items: safeItems,
      status: "pending",
      test_mode: Boolean(data.data.test_mode)
    };

    await redis(["SET", `shadowz:order:${orderId}`, JSON.stringify(order), "EX", "2592000"]);

    return res.status(200).json({
      success: true,
      order_id: orderId,
      checkout_url: data.data.checkout_url,
      amount: order.amount,
      test_mode: order.test_mode
    });
  } catch (e) {
    console.error(e);
    return res.status(500).json({ success: false, message: "خطأ في إعدادات السيرفر" });
  }
};
