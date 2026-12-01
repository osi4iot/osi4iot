package fem

import "sort"

// rcm numbers the nodes of a graph with Reverse Cuthill–McKee: order[k] is the
// node in position k. Each connected part starts at a pseudo-peripheral node.
func rcm(adj [][]int) []int {
	n := len(adj)
	order := make([]int, 0, n)
	done := make([]bool, n)
	level := make([]int, n)
	stamp := make([]int, n)
	round := 0
	// farthest walks the part of root in breadth: its depth, and the node of
	// least degree in the last level.
	farthest := func(root int) (depth, node int) {
		round++
		queue := []int{root}
		level[root], stamp[root] = 0, round
		for k := 0; k < len(queue); k++ {
			for _, w := range adj[queue[k]] {
				if stamp[w] != round {
					stamp[w], level[w] = round, level[queue[k]]+1
					queue = append(queue, w)
				}
			}
		}
		node = queue[len(queue)-1]
		depth = level[node]
		for _, v := range queue {
			if level[v] == depth && len(adj[v]) < len(adj[node]) {
				node = v
			}
		}
		return depth, node
	}
	byDegree := sequence(0, n-1, 1)
	sort.SliceStable(byDegree, func(a, b int) bool { return len(adj[byDegree[a]]) < len(adj[byDegree[b]]) })
	for _, root := range byDegree {
		if done[root] {
			continue
		}
		depth, next := farthest(root)
		for tries := 0; tries < 10; tries++ {
			d, other := farthest(next)
			if d <= depth {
				break
			}
			depth, root, next = d, next, other
		}
		head := len(order)
		order = append(order, root)
		done[root] = true
		for ; head < len(order); head++ {
			from := len(order)
			for _, w := range adj[order[head]] {
				if !done[w] {
					done[w] = true
					order = append(order, w)
				}
			}
			fresh := order[from:]
			sort.SliceStable(fresh, func(a, b int) bool { return len(adj[fresh[a]]) < len(adj[fresh[b]]) })
		}
	}
	for i, j := 0, len(order)-1; i < j; i, j = i+1, j-1 {
		order[i], order[j] = order[j], order[i]
	}
	return order
}
