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
        <h1 className={styles.heading}>Cost Pricing</h1>
        <p className={styles.text}>
          Retail prices from your cost per item: markup rules, .99 price endings, preview and one-click undo.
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
            <strong>Markup rules</strong>. By collection, product type, vendor,
            tag and cost range; the first matching rule wins.
          </li>
          <li>
            <strong>Price endings</strong>. Round up to .99, …9.99, …90 or any
            ending you like.
          </li>
          <li>
            <strong>Safe by design</strong>. Preview every change, undo any run,
            and reprice automatically when costs change.
          </li>
        </ul>
      </div>
    </div>
  );
}
