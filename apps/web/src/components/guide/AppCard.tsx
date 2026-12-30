import { renderSVG } from "uqr";
import { Card, CardHeader } from "@/components/ui";
import { InstallHere } from "@/components/InstallApp";
import { appAddress } from "@/lib/app";

const link = "font-medium text-accent-700 underline underline-offset-2 hover:text-accent-800";

/** Guide: PrismGEO as an app. On a computer it shows a code to open the same PrismGEO on a phone. */
export function AppCard({ mayManage }: { mayManage: boolean }) {
  const address = appAddress();
  return (
    <Card id="app" className="scroll-mt-20">
      <CardHeader title="Use it as an app" description="PrismGEO on your home screen, in its own window. Nothing to download from a store, and no results are saved on the phone." />
      <div className="grid gap-x-10 gap-y-6 p-5 md:grid-cols-2">
        <div className="space-y-3">
          <h3 className="font-medium text-zinc-900">On this device</h3>
          <InstallHere />
        </div>
        <div className="hidden space-y-3 md:block">
          <h3 className="font-medium text-zinc-900">On your phone</h3>
          {address ? (
            <div className="flex items-center gap-5">
              <div className="h-36 w-36 shrink-0 rounded-lg border border-zinc-200 bg-white p-2" role="img" aria-label={`Code to open ${address} on a phone`} dangerouslySetInnerHTML={{ __html: renderSVG(address, { border: 0 }) }} />
              <ol className="list-decimal space-y-1.5 pl-5 text-sm leading-relaxed text-zinc-700">
                <li>Point the phone&apos;s camera at the code and open the link.</li>
                <li>Sign in if you are asked to.</li>
                <li>Choose Install in the menu, and follow the steps.</li>
              </ol>
            </div>
          ) : (
            <p className="text-sm leading-relaxed text-zinc-700">
              A phone needs a secure address (https) to open this PrismGEO.{" "}
              {mayManage ? (
                <>
                  <a href="https://github.com/IliasSami/prism-geo#on-your-phone" target="_blank" rel="noreferrer" className={link}>
                    Two free ways to get one
                  </a>
                  . The code for your phone then appears here.
                </>
              ) : (
                "Ask your admin for it."
              )}
            </p>
          )}
        </div>
      </div>
    </Card>
  );
}
