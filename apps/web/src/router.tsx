import { sanitizeReturnPath } from "@saved-resources/shared/auth-validation";
import {
  useCallback,
  useEffect,
  useState,
  type AnchorHTMLAttributes,
  type MouseEvent,
  type ReactNode,
} from "react";
import { RouterContext, useRouter, type RouterLocation } from "./router-hooks.js";

function readLocation(): RouterLocation {
  return {
    pathname: window.location.pathname || "/",
    search: window.location.search || "",
  };
}

export function RouterProvider({ children }: { children: ReactNode }) {
  const [location, setLocation] = useState<RouterLocation>(() => readLocation());

  useEffect(() => {
    const onPopState = () => {
      setLocation(readLocation());
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  useEffect(() => {
    const heading = document.querySelector("main h1");
    if (heading instanceof HTMLElement) {
      heading.setAttribute("tabindex", "-1");
      heading.focus({ preventScroll: false });
    }
  }, [location.pathname]);

  const navigate = useCallback((to: string, options?: { replace?: boolean }) => {
    const safeTo = sanitizeReturnPath(to, "/");
    if (options?.replace) {
      window.history.replaceState(null, "", safeTo);
    } else {
      window.history.pushState(null, "", safeTo);
    }
    setLocation(readLocation());
  }, []);

  return <RouterContext.Provider value={{ location, navigate }}>{children}</RouterContext.Provider>;
}

interface LinkProps extends Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> {
  to: string;
}

export function Link({ to, onClick, children, ...rest }: LinkProps) {
  const { navigate } = useRouter();
  const safeTo = sanitizeReturnPath(to, "/");

  const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event);
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }
    event.preventDefault();
    navigate(safeTo);
  };

  return (
    <a href={safeTo} onClick={handleClick} {...rest}>
      {children}
    </a>
  );
}
