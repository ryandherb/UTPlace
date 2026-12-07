import { LegalPage } from './LegalPage.tsx'

const CONTACT_EMAIL = import.meta.env.VITE_CONTACT_EMAIL;

export function PrivacyPage() {
  return (
    <LegalPage title="Privacy Policy" updated="December 7, 2026">
      <p>
        UTPlace ("we" or "us") is a shared pixel canvas for students. This page explains what
        information we collect, how we use and store it, what other people can see, and how to
        delete your account. We collect only what we need to run the canvas and keep it fair.
      </p>

      <h3>Information we collect</h3>
      <ul>
        <li>
          <strong>Your account.</strong> When you sign up we collect your university email address
          and a password. Your password is handled by our sign-in provider, Supabase, which stores
          it in hashed form. We never see or store your password ourselves.
        </li>
        <li>
          <strong>Your display name.</strong> You get a randomly generated display name, which you
          can change. Display names are checked against a profanity filter.
        </li>
        <li>
          <strong>Pixels you place.</strong> For every pixel you place, we record which pixel, its
          color, the time, and your account.
        </li>
        <li>
          <strong>Chat messages.</strong> Chat messages are sent live to everyone in chat and are
          not saved. To let moderators act on a message, we keep a record of who sent it for one
          hour, then delete it.
        </li>
        <li>
          <strong>Technical information.</strong> Like most websites, our server logs requests,
          which include your IP address, the page or action requested, and the time. We use these
          logs to keep the site running and to investigate abuse.
        </li>
        <li>
          <strong>Sign-in network and browser.</strong> When you use UTPlace while signed in, we
          store the IP address and browser type (user agent) you used, with your account and the
          time. Moderators use this only to look into botting and alternate accounts, which the
          Terms prohibit.
        </li>
      </ul>

      <h3>How we use it</h3>
      <ul>
        <li>To check that you are a student with a confirmed university email address.</li>
        <li>To keep you signed in and enforce the cooldown between pixels.</li>
        <li>To show the canvas, its history and timelapses, and the list of who is online.</li>
        <li>To moderate the canvas and chat, including muting or banning accounts that break the rules.</li>
        <li>To send emails you ask for, such as account confirmation and password reset.</li>
      </ul>
      <p>
        We do not sell your information, show ads, or use third-party analytics or tracking.
      </p>

      <h3>What other people can see</h3>
      <ul>
        <li>
          <strong>Everyone:</strong> the canvas and its full history (which pixels were placed,
          in which colors and when, but not by whom), your display name in chat, in the online
          list and on the leaderboard (with how many pixels you've placed), and the chat messages
          you send.
        </li>
        <li>
          <strong>Moderators:</strong> who placed a given pixel (by email address or display name)
          and when, so they can find and undo vandalism, and who sent a chat message in the past hour.
          Admins can also see the IP addresses and browser types stored with accounts.
        </li>
      </ul>
      <p>Your email address is never shown to other users.</p>

      <h3>Cookies and local storage</h3>
      <p>
        We use one cookie, <code>utplace_session</code>, to keep you signed in. It lasts 30 days
        or until you sign out. Your browser's local storage holds your sign-in with Supabase and
        remembers which announcements you have dismissed. We do not use advertising or tracking
        cookies.
      </p>

      <h3>Where your information is stored</h3>
      <p>
        Your account, display name and pixel history are stored in a database hosted by Supabase.
        Sessions, cooldowns and the current canvas are kept in a Redis database on our servers.
        Account emails are sent through an email provider. These services process data only to
        run UTPlace for us. Data is stored in the United States.
      </p>

      <h3>How long we keep it</h3>
      <ul>
        <li>Account information and pixel history: for as long as your account exists.</li>
        <li>Sessions: 30 days, or until you sign out.</li>
        <li>Chat message authors: one hour. Chat messages themselves are never stored.</li>
        <li>IP addresses and browser types stored with your account: 90 days after we last saw them.</li>
        <li>Server logs: kept only as long as we need them to run the site and look into problems.</li>
      </ul>

      <h3>Deleting your account</h3>
      <p>
        To delete your account, email us at{' '}
        <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a> from your university address. We
        will delete your account, email address and display name. Pixels you placed stay on the
        canvas and in its history, but they will no longer be linked to you. You can also ask us
        for a copy of the information we hold about you.
      </p>

      <h3>Changes to this policy</h3>
      <p>
        If we change this policy, we will update the date at the top of this page. For significant
        changes, we will also post an announcement on the canvas.
      </p>

      <h3>Contact</h3>
      <p>
        Questions about your privacy? Email{' '}
        <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>.
      </p>
    </LegalPage>
  )
}
