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
        <h1 className={styles.heading}>Cart Goals</h1>
        <p className={styles.text}>
          Free shipping, discount and free gift goals with a live progress bar in the cart.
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
            <strong>Up to 3 goals</strong>. Free shipping, a percentage discount, a free gift
            or any bonus you like.
          </li>
          <li>
            <strong>Live progress bar</strong>. In the cart, the cart drawer and next to the
            add-to-cart button; updates instantly as the cart changes.
          </li>
          <li>
            <strong>Applied automatically</strong>. The discount and the gift are applied by a
            Shopify discount, in every currency your store sells in.
          </li>
        </ul>
      </div>
    </div>
  );
}
