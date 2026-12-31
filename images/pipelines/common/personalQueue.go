package common

import "sync"

// PersonalQueue keeps, for a wire whose buffer is full, the last message of each person that simulates.
type PersonalQueue struct {
	mu     sync.Mutex
	order  []string
	latest map[string]Message
	// somebody takes the messages with Next
	draining bool
}

// Put sends the message at once if none waits and there is room in the channel. Otherwise it waits in the place of the
// earlier one of its person; true: the caller must take those that wait, with Next, until it gives nil.
func (q *PersonalQueue) Put(person string, msg Message, channel chan Message) bool {
	q.mu.Lock()
	defer q.mu.Unlock()
	if !q.draining {
		select {
		case channel <- msg:
			return false
		default:
		}
	}
	if q.latest == nil {
		q.latest = map[string]Message{}
	}
	if _, waits := q.latest[person]; !waits {
		q.order = append(q.order, person)
	}
	q.latest[person] = msg
	start := !q.draining
	q.draining = true
	return start
}

// Next takes the message of who waits since longer ago; nil: there is none, and nobody takes them any more.
func (q *PersonalQueue) Next() Message {
	q.mu.Lock()
	defer q.mu.Unlock()
	if len(q.order) == 0 {
		q.draining = false
		return nil
	}
	person := q.order[0]
	q.order = q.order[1:]
	msg := q.latest[person]
	delete(q.latest, person)
	return msg
}

// Clear forgets what waits.
func (q *PersonalQueue) Clear() {
	q.mu.Lock()
	defer q.mu.Unlock()
	q.order, q.latest, q.draining = nil, nil, false
}
