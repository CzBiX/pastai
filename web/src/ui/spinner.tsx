export function Spinner(props: { class?: string }) {
  return (
    <span class={["icon-[carbon--circle-dash] size-4 animate-spin", props.class]} role="img" aria-label="Loading" />
  );
}
