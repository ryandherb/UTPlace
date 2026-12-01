import { LegalPage } from './LegalPage.tsx'

const CONTACT_EMAIL = import.meta.env.VITE_CONTACT_EMAIL;

export function TermsPage() {
  return (
    <LegalPage title="Terms of Service" updated="December 1, 2026">
      <p>
        By using UTPlace, you are agreeing to adhere
        to the rules and specifications detailed below. Failure to adhere
        to these rules may result in temporary or permanent removal of account
        on UTPlace, as well as potentially being reported to the university. 
      </p>

      <h3>General Usage Rules</h3>
      <ol>
        <li>
          <strong>Content.</strong> All content on UTPlace including drawings, chat messages,
          display names, etc. must be "Safe For Work". This prohibits material that contains
          sexually explicit content, graphic violence, targeted harassment, hate speech or anything
          considered to be harmful to cultivating an inclusive community.
        </li>
        <li>
          <strong>Botting / Scripts.</strong> The use of automated scripting or botting to interact with
          UTPlace is strictly prohibited.
        </li>
        <li>
          <strong>User Interaction.</strong> User interaction facilitated through the chat feature or the
          canvas itself is subject to the content rule described above. In addition to this rule, spamming
          the built-in chat function may result in a temporary mute.
        </li>
        <li>
          <strong>Alternate Accounts.</strong> Users are limited to one (1) account on UTPlace. If alternate
          accounts belonging to the same person are found, each account will be deleted and the user will be 
          indefinitely banned from using UTPlace. 
        </li>
        <li>
          <strong>Bugs / Use of Service.</strong> The utilization of bugs (unintended exploits in UTPlace) 
          is prohibited. Report any bugs found to <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>.
          In addition, intentionally disrupting or attacking the service of UTPlace will result in a permanent
          ban, as well as notification to the proper authorities when necessary.
        </li>
        <li>
          <strong>Personal Information.</strong> The sharing, posting, drawing or any other form of reproducing
          another user's personal information on UTPlace is not allowed. This includes phone numbers, emails,
          personal indentifiers and any other potentially sensentive informatoin. 
        </li>
      </ol>
      <p>
        In addition to the above rules, UTPlace reserves the right to moderate any and all content on UTPlace as
        it sees fit. This includes any other unwanted conduct not expressly covered here, as well as conduct off
        platform.
      </p>

      <h3>Moderation</h3>
      <p>
        Due to our focus on cultivating an inclusive and welcoming community on UTPlace, we reserve the right
        to moderate actions on UTPlace in accordance with the general usage rules. This includes setting / removing pixels,
        banning user accounts, muting users or deleting chat messages and, in extreme cases, escalating to notifying the university. 
      </p>
      <p>
        University notification is reserved only for conduct violating university policy or the law. All other violations
        will be handled through the built-in moderation functions and account moderation. 
      </p>

      <h3>Affiliation Disclaimer</h3>
      <p>
        UTPlace is independent and is not affiliated with, sponsored by, or endorsed by The University of Texas at Austin.
      </p>

      <h3>Changes to Terms and Conditions</h3>
      <p>
        UTPlace may change these terms, in which case the date at the top will change
        accordingly.
      </p>

      <h3>Contact</h3>
      <p>
        Questions about the terms? Email{' '}
        <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>.
      </p>
    </LegalPage>
  )
}
