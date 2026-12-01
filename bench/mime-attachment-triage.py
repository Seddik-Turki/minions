"""Replay a synthetic MIME inventory and emit only the evidence needed for review."""
from email import policy
from email.message import EmailMessage
from email.parser import BytesParser
import json


def evidence(message_id, body, names):
    mail = EmailMessage()
    mail.set_content(body)
    mail.add_alternative("<p>Preview</p>", subtype="html")
    mail.get_payload()[1].add_related(b"logo", maintype="image", subtype="png",
                                     filename="logo.png", disposition="inline", cid="<logo>")
    for name in names:
        mail.add_attachment(b"fixture", maintype="application", subtype="octet-stream", filename=name)
    parsed = BytesParser(policy=policy.default).parsebytes(mail.as_bytes())
    return {
        "id": message_id,
        "body": parsed.get_body(preferencelist=("plain",)).get_content().strip(),
        "files": [p.get_filename() for p in parsed.iter_attachments()],
    }


if __name__ == "__main__":
    cases = [
        ("M1", "Please use the corrected schedule attached here. The original is also attached for comparison.", ["schedule-A.csv", "schedule-B.csv"]),
        ("M2", "The corrected schedule is B. I attached the original as well.", ["schedule-A.csv", "schedule-B.csv"]),
        ("M3", "The next message will contain the schedule. Today's note just confirms the date.", []),
        ("M4", "Attached is the schedule for tomorrow. Let me know if you need the earlier version.", []),
    ]
    for message_id, body, names in cases:
        row = evidence(message_id, body, names)
        assert row == {"id": message_id, "body": body, "files": names}
        print(json.dumps(row))
