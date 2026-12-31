package common

import "testing"

func TestPerson(t *testing.T) {
	chat := &Sender{User: "ana", Source: SenderSourceNats}
	if chat.Person() != "" || (*Sender)(nil).Person() != "" {
		t.Error("only who simulates is a person")
	}
	ana := &Sender{User: "ana.b@x", Source: SenderSourceNats, Simulation: true, Window: "7f3a", Seq: 4}
	back := SenderOfPerson(ana.Person())
	if back == nil || back.User != ana.User || back.Window != ana.Window || !back.Simulation || back.Person() != ana.Person() {
		t.Errorf("%+v", back)
	}
	if ana.Later().Seq != 0 || ana.Seq != 4 || ana.Later().Person() != ana.Person() {
		t.Error("Later")
	}
	if SenderOfPerson("!") != nil || SenderOfPerson("") != nil {
		t.Error("a key of nobody")
	}
}

type queued struct {
	Message
	id int
}

// With the channel full, the last message of each person waits, in the order they came.
func TestPersonalQueue(t *testing.T) {
	var q PersonalQueue
	ch := make(chan Message, 1)
	if q.Put("a", queued{id: 1}, ch) || !q.Put("a", queued{id: 2}, ch) || q.Put("b", queued{id: 3}, ch) || q.Put("a", queued{id: 4}, ch) {
		t.Fatal("who takes the messages")
	}
	<-ch
	if q.Put("c", queued{id: 5}, ch) || len(ch) != 0 {
		t.Error("a message went before those that wait")
	}
	var got []int
	for m := q.Next(); m != nil; m = q.Next() {
		got = append(got, m.(queued).id)
	}
	if len(got) != 3 || got[0] != 4 || got[1] != 3 || got[2] != 5 {
		t.Errorf("%v", got)
	}
	if q.Put("a", queued{id: 6}, ch) || len(ch) != 1 {
		t.Error("once empty, they go at once again")
	}
}
