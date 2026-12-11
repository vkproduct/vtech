import type { LoaderFunctionArgs } from "react-router";
import { redirect, Form, useLoaderData } from "react-router";

import { login } from "../../shopify.server";

import styles from "./styles.module.css";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const url = new URL(request.url);

  if (url.searchParams.get("shop")) {
    throw redirect(`/app?${url.searchParams.toString()}`);
  }

  return { showForm: Boolean(login) };
};

export default function App() {
  const { showForm } = useLoaderData<typeof loader>();

  return (
    <div className={styles.index}>
      <div className={styles.content}>
        <h1 className={styles.heading}>Low Stock Alerts</h1>
        <p className={styles.text}>
          Know what is running out before it sells out: alerts by email, Slack or Telegram, sales forecast and purchase lists by supplier.
        </p>
        {showForm && (
          <Form className={styles.form} method="post" action="/auth/login">
            <label className={styles.label}>
              <span>Shop domain</span>
              <input className={styles.input} type="text" name="shop" />
              <span>e.g: my-shop-domain.myshopify.com</span>
            </label>
            <button className={styles.button} type="submit">
              Log in
            </button>
          </Form>
        )}
        <ul className={styles.list}>
          <li>
            <strong>Low stock thresholds</strong>. Store-wide, per location,
            per collection, product or variant, or by days of sales left.
          </li>
          <li>
            <strong>Alerts that do not spam</strong>. One message per change,
            quiet hours and a daily digest by email, Slack or Telegram.
          </li>
          <li>
            <strong>Reorder by supplier</strong>. Sales velocity, days of
            cover, reorder quantity and cost, CSV purchase lists.
          </li>
        </ul>
      </div>
    </div>
  );
}
